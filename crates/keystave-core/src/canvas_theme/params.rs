//! Inline module params (`docs/standards/schemas-and-modes.md` §5.6): a `modules` entry may be
//! `{ use: <module>, params: { <name>: <number | hex color> } }` instead of a bare module id. The host
//! checks the grammar and merges params along `extends`; the HUD, which owns the modules, checks each
//! name against the module's param list and clamps it to the param's range.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::normalize_hex;

/// Most params one slot may set.
const MAX_PARAMS_PER_SLOT: usize = 24;
const MAX_PARAM_NAME_CHARS: usize = 32;
/// A bound that only catches typos; every module param has a much narrower range in the HUD.
const MAX_PARAM_MAGNITUDE: f64 = 10_000.0;

/// One module param: a number, or a color written `#RGB` / `#RRGGBB` (normalized to `#RRGGBB`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CanvasThemeParam {
    Number(f64),
    Color(String),
}

/// The params set for one slot, by name.
pub type CanvasThemeModuleParams = BTreeMap<String, CanvasThemeParam>;

/// A `modules` entry as written in a theme file.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(super) enum ModuleEntryField {
    Id(String),
    Configured(ConfiguredModuleField),
}

/// `{ use, params }`. Without `use` the params apply to the module the theme inherits for that slot.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ConfiguredModuleField {
    #[serde(rename = "use", default)]
    pub(super) module: Option<String>,
    #[serde(default)]
    pub(super) params: BTreeMap<String, serde_yaml::Value>,
}

/// Checks one slot's params: camelCase names, at most [`MAX_PARAMS_PER_SLOT`], numbers or hex colors.
pub(super) fn check_module_params(
    slot: &str,
    raw: BTreeMap<String, serde_yaml::Value>,
) -> Result<CanvasThemeModuleParams, String> {
    if raw.len() > MAX_PARAMS_PER_SLOT {
        return Err(format!(
            "module `{slot}` sets {} params (at most {MAX_PARAMS_PER_SLOT})",
            raw.len()
        ));
    }
    raw.into_iter()
        .map(|(name, value)| {
            if !is_param_name(&name) {
                return Err(format!(
                    "param `{slot}.{name}` must be a camelCase name of at most {MAX_PARAM_NAME_CHARS} characters"
                ));
            }
            let value = match value {
                serde_yaml::Value::Number(number) => number
                    .as_f64()
                    .filter(|value| value.is_finite() && value.abs() <= MAX_PARAM_MAGNITUDE)
                    .map(CanvasThemeParam::Number),
                serde_yaml::Value::String(text) => {
                    normalize_hex(text.trim(), false).map(CanvasThemeParam::Color)
                }
                _ => None,
            }
            .ok_or_else(|| {
                format!("param `{slot}.{name}` must be a number or a hex color (`#RGB` / `#RRGGBB`)")
            })?;
            Ok((name, value))
        })
        .collect()
}

fn is_param_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= MAX_PARAM_NAME_CHARS
        && chars.next().is_some_and(|first| first.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_alphanumeric())
}

/// A `modules` entry as a theme file writes it: the bare id, or `{ use, params }` with params.
pub(super) fn module_entry_yaml(
    module: Option<&str>,
    params: Option<&CanvasThemeModuleParams>,
) -> serde_yaml::Value {
    let params = params.filter(|params| !params.is_empty());
    match (module, params) {
        (Some(module), None) => serde_yaml::Value::String(module.to_string()),
        (module, params) => {
            let mut entry = serde_yaml::Mapping::new();
            if let Some(module) = module {
                entry.insert("use".into(), module.into());
            }
            let params: serde_yaml::Mapping = params
                .into_iter()
                .flatten()
                .map(|(name, value)| {
                    let value = match value {
                        CanvasThemeParam::Number(number) => serde_yaml::Value::from(*number),
                        CanvasThemeParam::Color(color) => serde_yaml::Value::from(color.as_str()),
                    };
                    (serde_yaml::Value::from(name.as_str()), value)
                })
                .collect();
            entry.insert("params".into(), serde_yaml::Value::Mapping(params));
            serde_yaml::Value::Mapping(entry)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(yaml: &str) -> Result<CanvasThemeModuleParams, String> {
        check_module_params("territory3d", serde_yaml::from_str(yaml).expect("yaml"))
    }

    #[test]
    fn params_take_numbers_and_hex_colors() {
        let checked = params("deckOpacity: 0.4\ntop: \"#abc\"\n").expect("valid");
        assert_eq!(checked["deckOpacity"], CanvasThemeParam::Number(0.4));
        assert_eq!(
            checked["top"],
            CanvasThemeParam::Color("#AABBCC".to_string())
        );
    }

    #[test]
    fn params_refuse_bad_names_and_values() {
        for (yaml, expected) in [
            ("DeckOpacity: 0.4\n", "camelCase"),
            ("deck-opacity: 0.4\n", "camelCase"),
            ("top: red\n", "hex color"),
            ("top: true\n", "hex color"),
            ("deckOpacity: 1.0e9\n", "number"),
            ("top: { r: 1 }\n", "hex color"),
        ] {
            let err = params(yaml).expect_err(yaml);
            assert!(err.contains(expected), "{yaml}: {err}");
        }
    }

    #[test]
    fn entries_write_back_as_ids_or_use_and_params() {
        assert_eq!(
            module_entry_yaml(Some("flagstone"), None),
            serde_yaml::Value::from("flagstone")
        );
        let set = params("deckOpacity: 0.4\n").expect("valid");
        let written =
            serde_yaml::to_string(&module_entry_yaml(Some("sandstone"), Some(&set))).expect("yaml");
        assert_eq!(written, "use: sandstone\nparams:\n  deckOpacity: 0.4\n");
        let inherited = serde_yaml::to_string(&module_entry_yaml(None, Some(&set))).expect("yaml");
        assert_eq!(inherited, "params:\n  deckOpacity: 0.4\n");
    }
}
