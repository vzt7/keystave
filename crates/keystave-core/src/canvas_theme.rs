//! Canvas themes (`docs/modules/canvas-themes.md`): the schema 1 theme file, the built-in presets in
//! `assets/canvas-themes/`, and the catalog that layers the vault's `.keystave/themes/*.yml` over them.
//!
//! A theme file is data only. Every token value is checked against a strict color grammar, so a
//! vault file can never smuggle CSS or markup into the HUD. Loading never fails: a broken file
//! becomes a diagnostic and the built-in it would have replaced stays in place.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::templates;

mod color;
mod manage;
mod params;
mod save;

pub use manage::{
    delete_theme_in_ks_dir, delete_vault_theme, rename_theme_in_ks_dir, rename_vault_theme,
};
pub use params::{CanvasThemeModuleParams, CanvasThemeParam};
pub use save::{save_theme_in_ks_dir, save_vault_theme, CanvasThemeDraft};

use color::{
    auto_branch_hues, contrast_ratio, delta_e, hue_degrees, hue_gap, mix_hex, oklab, oklch_hex, Lab,
};
use params::{check_module_params, ModuleEntryField};

pub const CANVAS_THEME_SCHEMA: u32 = 1;
pub const DEFAULT_CANVAS_THEME_ID: &str = "studio";

/// Built-in presets in toolbar and cycle order, the default first.
const BUILTIN_THEME_FILES: [(&str, &str); 5] = [
    ("studio", include_str!("../assets/canvas-themes/studio.yml")),
    ("cosmos", include_str!("../assets/canvas-themes/cosmos.yml")),
    ("sky", include_str!("../assets/canvas-themes/sky.yml")),
    (
        "metropolis",
        include_str!("../assets/canvas-themes/metropolis.yml"),
    ),
    ("oasis", include_str!("../assets/canvas-themes/oasis.yml")),
];

/// The built-in ids before the P4 rename (`docs/modules/canvas-themes.md` §4.4). They stay valid
/// wherever a theme id is read: `default_theme`, `set_visual_theme`, `extends` and vault file ids.
const THEME_ID_ALIASES: [(&str, &str); 4] = [
    ("maquette", "cosmos"),
    ("glass", "sky"),
    ("tabletop", "metropolis"),
    ("terrain", "oasis"),
];

/// Node status colors a theme accent or principle tier must not resemble (`docs/modules/canvas-themes.md` §6.2).
const STATUS_COLORS: [(&str, &str); 2] = [("falsified", "#F43F5E"), ("stale", "#F59E0B")];
const MIN_ACCENT_STATUS_DELTA_E: f64 = 0.15;
const MIN_ACCENT_STATUS_HUE_GAP: f64 = 30.0;

/// What-if branch colors (§6.2, §6.3): each accent keeps away from the statuses, the principle tier
/// and the mainline accent, and from the other branches.
const BRANCH_PALETTE_SIZE: usize = 6;
const MIN_BRANCH_DELTA_E: f64 = 0.07;
const MIN_BRANCH_HUE_GAP: f64 = 30.0;
/// An auto palette keeps a wider berth from the status hues than the 30° minimum, so no picked
/// branch (an olive, a mustard, a pink) reads as stale or falsified.
const AUTO_BRANCH_STATUS_HUE_GAP: f64 = 45.0;
const MIN_BRANCH_PAIR_DELTA_E: f64 = 0.05;
/// OKLCH `(lightness, chroma)` of an auto branch accent and of the text and card tints derived from
/// every branch accent's hue.
const BRANCH_ACCENT_LC: (f64, f64) = (0.74, 0.14);
const BRANCH_TEXT_LC: (f64, f64) = (0.92, 0.05);
const BRANCH_SURFACE_LC: (f64, f64) = (0.20, 0.03);
const BRANCH_HEADER_LC: (f64, f64) = (0.24, 0.035);

/// Minimum WCAG contrast of card text on `surface.card` (§6.2).
const MIN_INK_CONTRAST: [(&str, f64); 2] = [("ink.body", 7.0), ("ink.muted", 4.5)];

const MAX_EXTENDS_DEPTH: usize = 4;
const MAX_ID_CHARS: usize = 40;
const MAX_NAME_CHARS: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TokenKind {
    /// `#RGB` / `#RRGGBB`, normalized to upper-case `#RRGGBB` (the HUD cross-fades these).
    Hex,
    /// A hex color (3, 6 or 8 digits) or a numeric `rgb()` / `rgba()`.
    Color,
    /// `null` or a [`TokenKind::Color`].
    OptionalColor,
    /// `auto`, or 6 hex colors separated by spaces or commas (normalized to `#RRGGBB` joined by spaces).
    Palette,
    /// A decimal number in the token's [`NUMBER_TOKEN_RANGES`] range (written as a YAML number or string).
    Number,
}

const TOKEN_KINDS: [(&str, TokenKind); 21] = [
    ("canvas.ground", TokenKind::Hex),
    ("canvas.grid", TokenKind::Hex),
    ("accent.primary", TokenKind::Hex),
    ("accent.core", TokenKind::Hex),
    ("surface.wall", TokenKind::Hex),
    ("surface.wallPrinciple", TokenKind::Hex),
    ("surface.deck", TokenKind::Hex),
    ("surface.deckPrinciple", TokenKind::Hex),
    ("surface.plate3d", TokenKind::Hex),
    ("surface.card", TokenKind::Hex),
    ("surface.cardRaised", TokenKind::Hex),
    ("caption.pillFill", TokenKind::Color),
    ("caption.pillStroke", TokenKind::OptionalColor),
    ("tier.principle", TokenKind::Hex),
    ("ink.primary", TokenKind::Hex),
    ("ink.body", TokenKind::Hex),
    ("ink.muted", TokenKind::Hex),
    ("ink.faint", TokenKind::Hex),
    ("branch.palette", TokenKind::Palette),
    ("motion.transitionSec", TokenKind::Number),
    ("material.accentMix", TokenKind::Number),
];

/// `(token, min, max)` of the [`TokenKind::Number`] tokens (§4.3).
const NUMBER_TOKEN_RANGES: [(&str, f64, f64); 2] = [
    ("motion.transitionSec", 0.1, 2.0),
    ("material.accentMix", 0.0, 1.0),
];

/// The shared base every theme starts from (§7.1): the principle tier, the card ink ladder from
/// `DESIGN.md`, the auto branch palette, the switch duration and how strongly a node's status color
/// tints its sculpture. A theme file or its `extends` chain may override them.
const SHARED_TOKEN_DEFAULTS: [(&str, &str); 8] = [
    ("tier.principle", "#EDE8D9"),
    ("ink.primary", "#FAF9F5"),
    ("ink.body", "#D4D2CA"),
    ("ink.muted", "#A09D96"),
    ("ink.faint", "#6C6A64"),
    ("branch.palette", "auto"),
    ("motion.transitionSec", "0.44"),
    ("material.accentMix", "0.38"),
];

/// How far `canvas.grid` sits from `canvas.ground` towards white when a theme derives it.
const GRID_GROUND_MIX: f64 = 0.06;

/// Tokens added after schema 1 shipped, filled from older tokens when a file (or its `extends`
/// chain) leaves them out, so a theme that was complete before stays complete. In order:
/// `(token, from token, mixed towards, amount)`.
const DERIVED_TOKENS: [(&str, &str, &str, f64); 3] = [
    ("canvas.grid", "canvas.ground", "#FFFFFF", GRID_GROUND_MIX),
    ("surface.card", "surface.plate3d", "#FFFFFF", 0.0),
    ("surface.cardRaised", "surface.card", "#FFFFFF", 0.04),
];

const MODULE_SLOTS: [&str; 8] = [
    "backdrop3d",
    "territory3d",
    "sculpture3d",
    "mesh_family",
    "territory_props",
    "edge",
    "backdrop2d",
    "card",
];

/// Module slots added after schema 1 shipped, with the module an older file gets when it leaves
/// them out.
const MODULE_DEFAULTS: [(&str, &str); 3] = [
    ("edge", "filament"),
    ("backdrop2d", "dots"),
    ("card", "obsidian"),
];

/// `sdf_world: <world>` is shorthand for the three WebGL slots of one built-in world; explicit
/// `backdrop3d` / `territory3d` / `sculpture3d` entries in the same file win over it.
const SDF_WORLD_PRESETS: [(&str, [&str; 3]); 5] = [
    ("cosmos", ["starchart", "indigo", "orrery"]),
    ("sky", ["topo", "slate", "terrace"]),
    ("metropolis", ["motherboard", "carbon", "mainframe"]),
    ("oasis", ["flagstone", "sandstone", "obelisk"]),
    ("studio", ["dotgrid", "graphite", "plaster"]),
];
const SDF_WORLD_SLOTS: [&str; 3] = ["backdrop3d", "territory3d", "sculpture3d"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CanvasThemeName {
    pub zh: String,
    pub en: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CanvasThemeSource {
    Builtin,
    Vault,
}

/// Which HUD style module draws each part of the scene. The values are module ids the HUD owns
/// (`apps/desktop/src/sdf/*Modules.ts`, `meshes3d.ts`, `sandboxProps3d.ts`, plus bundled plugins);
/// the HUD falls back to the default theme's module for an id it does not know.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CanvasThemeModules {
    pub backdrop3d: String,
    pub territory3d: String,
    pub sculpture3d: String,
    pub mesh_family: String,
    pub territory_props: String,
    pub edge: String,
    pub backdrop2d: String,
    pub card: String,
}

/// One what-if branch color set: the accent plus text and card tints at the accent's hue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CanvasThemeBranchSwatch {
    pub accent: String,
    pub text: String,
    pub surface_tint: String,
    pub header_tint: String,
}

/// A theme with its `extends` chain merged and every token and module present.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedCanvasTheme {
    pub id: String,
    pub name: CanvasThemeName,
    /// I18N key of the display name; built-in themes only.
    pub i18n_key: Option<String>,
    /// Former ids that still select this theme (§4.4).
    pub aliases: Vec<String>,
    pub source: CanvasThemeSource,
    pub tokens: BTreeMap<String, Option<String>>,
    pub modules: CanvasThemeModules,
    /// Params set for the module of each slot, merged along `extends` (only slots that set any).
    #[serde(default)]
    pub module_params: BTreeMap<String, CanvasThemeModuleParams>,
    /// The what-if branch colors resolved from `branch.palette`, in assignment order.
    pub branch_palette: Vec<CanvasThemeBranchSwatch>,
}

impl ResolvedCanvasTheme {
    /// A required color token (every token but `caption.pillStroke` is non-null after resolution).
    pub fn token(&self, key: &str) -> &str {
        self.tokens
            .get(key)
            .and_then(|value| value.as_deref())
            .unwrap_or("#000000")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CanvasThemeDiagnosticLevel {
    /// The theme was not loaded.
    Error,
    /// The theme loaded; part of its file was ignored.
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CanvasThemeDiagnostic {
    pub theme_id: String,
    pub file: String,
    pub level: CanvasThemeDiagnosticLevel,
    pub message: String,
}

/// All loadable themes, built-ins first in cycle order (a vault file may replace one in place),
/// then vault-only themes by id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CanvasThemeCatalog {
    pub themes: Vec<ResolvedCanvasTheme>,
    pub diagnostics: Vec<CanvasThemeDiagnostic>,
    /// Changes whenever `themes` or `diagnostics` change.
    pub revision: String,
}

impl CanvasThemeCatalog {
    /// The built-in presets alone.
    pub fn builtin() -> Self {
        let mut diagnostics = Vec::new();
        let layers = builtin_layers(&mut diagnostics);
        let themes = layers
            .values()
            .filter_map(|layer| resolve_layer(layer, &layers, &BTreeMap::new()).ok())
            .collect::<Vec<_>>();
        let ordered = BUILTIN_THEME_FILES
            .iter()
            .filter_map(|(id, _)| themes.iter().find(|theme| theme.id == *id).cloned())
            .collect();
        Self::with_revision(ordered, diagnostics)
    }

    /// The built-ins with `<vault_root>/.keystave/themes/*.yml` layered over them.
    pub fn load(vault_root: &Path) -> Self {
        Self::load_from_ks_dir(&vault_root.join(".keystave"))
    }

    /// The built-ins with `<ks_dir>/themes/*.yml` layered over them.
    pub fn load_from_ks_dir(ks_dir: &Path) -> Self {
        Self::load_layered(ks_dir, None)
    }

    /// The built-ins with `<home_ks_dir>/themes/*.yml` and (when distinct) `<vault_root>/.keystave/themes/*.yml`
    /// layered over them.
    pub fn load_layered(home_ks_dir: &Path, active_vault_root: Option<&Path>) -> Self {
        let mut diagnostics = Vec::new();
        let builtins = builtin_layers(&mut diagnostics);
        let mut vault = ks_dir_layers(home_ks_dir, &mut diagnostics);
        if let Some(vr) = active_vault_root {
            let proj_ks = vr.join(".keystave");
            let same_dir = match (fs::canonicalize(home_ks_dir), fs::canonicalize(&proj_ks)) {
                (Ok(a), Ok(b)) => a == b,
                _ => home_ks_dir == proj_ks,
            };
            if !same_dir {
                for (id, layer) in ks_dir_layers(&proj_ks, &mut diagnostics) {
                    vault.insert(id, layer);
                }
            }
        }

        let mut themes = Vec::new();
        for (id, _) in BUILTIN_THEME_FILES {
            let replaced = vault
                .get(id)
                .and_then(|layer| resolve_or_report(layer, &builtins, &vault, &mut diagnostics));
            if let Some(theme) = replaced {
                themes.push(theme);
            } else if let Some(layer) = builtins.get(id) {
                if let Ok(theme) = resolve_layer(layer, &builtins, &BTreeMap::new()) {
                    themes.push(theme);
                }
            }
        }
        for (id, layer) in &vault {
            if builtins.contains_key(id) {
                continue;
            }
            if let Some(theme) = resolve_or_report(layer, &builtins, &vault, &mut diagnostics) {
                themes.push(theme);
            }
        }
        Self::with_revision(themes, diagnostics)
    }

    /// The theme with this id or former id.
    pub fn get(&self, id: &str) -> Option<&ResolvedCanvasTheme> {
        let id = canonical_canvas_theme_id(id.trim());
        self.themes.iter().find(|theme| theme.id == id)
    }

    /// The theme with this id or former id, else the default theme, else the first theme.
    pub fn resolve_or_default(&self, id: &str) -> &ResolvedCanvasTheme {
        self.get(id)
            .or_else(|| self.get(DEFAULT_CANVAS_THEME_ID))
            .or_else(|| self.themes.first())
            .expect("the built-in canvas themes always resolve")
    }

    fn with_revision(
        themes: Vec<ResolvedCanvasTheme>,
        diagnostics: Vec<CanvasThemeDiagnostic>,
    ) -> Self {
        let mut hasher = DefaultHasher::new();
        serde_json::to_string(&(&themes, &diagnostics))
            .unwrap_or_default()
            .hash(&mut hasher);
        Self {
            themes,
            diagnostics,
            revision: format!("{:016x}", hasher.finish()),
        }
    }
}

/// The current id for `id`: a pre-P4 built-in id maps to the theme it was renamed to, any other id
/// is returned unchanged.
pub fn canonical_canvas_theme_id(id: &str) -> &str {
    THEME_ID_ALIASES
        .iter()
        .find(|(former, _)| *former == id)
        .map_or(id, |&(_, current)| current)
}

/// A cheap fingerprint of `<vault_root>/.keystave/themes/` (names, sizes, modification times), so
/// callers can reload the catalog only when a theme file changed.
pub fn themes_dir_signature(vault_root: &Path) -> String {
    themes_ks_dir_signature(&vault_root.join(".keystave"))
}

/// A cheap fingerprint of `<ks_dir>/themes/` (names, sizes, modification times).
pub fn themes_ks_dir_signature(ks_dir: &Path) -> String {
    let Ok(entries) = fs::read_dir(ks_dir.join("themes")) else {
        return "none".to_string();
    };
    let mut parts: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok()?;
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|age| age.as_nanos())
                .unwrap_or_default();
            Some(format!(
                "{}:{}:{}",
                entry.file_name().to_string_lossy(),
                meta.len(),
                modified
            ))
        })
        .collect();
    parts.sort();
    parts.join("|")
}

#[cfg(test)]
fn themes_dir(vault_root: &Path) -> std::path::PathBuf {
    vault_root.join(".keystave").join("themes")
}

/// One theme file after parsing and field checks, before its `extends` chain is merged.
#[derive(Debug, Clone)]
struct ThemeLayer {
    id: String,
    file: String,
    source: CanvasThemeSource,
    extends: Option<String>,
    name: Option<CanvasThemeName>,
    i18n_key: Option<String>,
    tokens: BTreeMap<String, Option<String>>,
    modules: BTreeMap<String, String>,
    /// Params by slot; a slot without a module here applies them to the inherited module.
    module_params: BTreeMap<String, CanvasThemeModuleParams>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ThemeFileV1 {
    schema: u32,
    id: String,
    #[serde(default)]
    extends: Option<String>,
    #[serde(default)]
    name: Option<ThemeNameField>,
    #[serde(default)]
    i18n_key: Option<String>,
    #[serde(default)]
    tokens: BTreeMap<String, serde_yaml::Value>,
    #[serde(default)]
    modules: BTreeMap<String, ModuleEntryField>,
    /// Bloom and depth of field from before the canvas drew neither: read so older files still load.
    #[serde(default)]
    fx: Option<serde_yaml::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ThemeNameField {
    Plain(String),
    Localized { zh: String, en: String },
}

/// The pre-schema format `Vault::init` used to write (`background_color`, `positive_edge_color`, ...).
#[derive(Debug, Deserialize)]
struct LegacyThemeFileV0 {
    id: String,
    #[serde(default)]
    name: Option<String>,
    background_color: String,
    #[serde(default)]
    positive_edge_color: Option<String>,
}

fn builtin_layers(diagnostics: &mut Vec<CanvasThemeDiagnostic>) -> BTreeMap<String, ThemeLayer> {
    let mut layers = BTreeMap::new();
    for (id, raw) in BUILTIN_THEME_FILES {
        let file = format!("builtin:{id}.yml");
        match parse_layer(raw, id, &file, CanvasThemeSource::Builtin, diagnostics) {
            Ok(Some(layer)) => {
                layers.insert(layer.id.clone(), layer);
            }
            Ok(None) => {}
            Err(message) => report(
                diagnostics,
                id,
                &file,
                CanvasThemeDiagnosticLevel::Error,
                message,
            ),
        }
    }
    layers
}

fn ks_dir_layers(
    ks_dir: &Path,
    diagnostics: &mut Vec<CanvasThemeDiagnostic>,
) -> BTreeMap<String, ThemeLayer> {
    let mut layers = BTreeMap::new();
    let Ok(entries) = fs::read_dir(ks_dir.join("themes")) else {
        return layers;
    };
    let mut paths: Vec<_> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && matches!(
                    path.extension().and_then(|ext| ext.to_str()),
                    Some("yml" | "yaml")
                )
                && !path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with('.'))
        })
        .collect();
    paths.sort();
    for path in paths {
        let stem = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("")
            .to_string();
        let file = format!(
            ".keystave/themes/{}",
            path.file_name().and_then(|n| n.to_str()).unwrap_or("")
        );
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(err) => {
                report(
                    diagnostics,
                    &stem,
                    &file,
                    CanvasThemeDiagnosticLevel::Error,
                    format!("cannot read the file: {err}"),
                );
                continue;
            }
        };
        match parse_layer(&raw, &stem, &file, CanvasThemeSource::Vault, diagnostics) {
            Ok(Some(layer)) => {
                if layers.contains_key(&layer.id) {
                    report(
                        diagnostics,
                        &layer.id,
                        &file,
                        CanvasThemeDiagnosticLevel::Error,
                        "another file already defines this id".to_string(),
                    );
                } else {
                    layers.insert(layer.id.clone(), layer);
                }
            }
            Ok(None) => {}
            Err(message) => report(
                diagnostics,
                &stem,
                &file,
                CanvasThemeDiagnosticLevel::Error,
                message,
            ),
        }
    }
    layers
}

/// Parses one file. `Ok(None)` is an untouched copy of a legacy template, which is skipped.
fn parse_layer(
    raw: &str,
    file_stem: &str,
    file: &str,
    source: CanvasThemeSource,
    diagnostics: &mut Vec<CanvasThemeDiagnostic>,
) -> Result<Option<ThemeLayer>, String> {
    let value: serde_yaml::Value =
        serde_yaml::from_str(raw).map_err(|err| format!("not valid YAML: {err}"))?;
    let is_legacy = value.get("schema").is_none() && value.get("background_color").is_some();
    if is_legacy {
        if templates::LEGACY_V0_THEME_TEMPLATES.contains(&raw) {
            return Ok(None);
        }
        let legacy: LegacyThemeFileV0 = serde_yaml::from_value(value)
            .map_err(|err| format!("not a valid legacy theme file: {err}"))?;
        return migrate_legacy(legacy, file_stem, file, diagnostics).map(Some);
    }
    let parsed: ThemeFileV1 = serde_yaml::from_value(value)
        .map_err(|err| format!("not a valid schema 1 theme file: {err}"))?;
    if parsed.schema != CANVAS_THEME_SCHEMA {
        return Err(format!(
            "unsupported schema {} (expected {CANVAS_THEME_SCHEMA})",
            parsed.schema
        ));
    }
    check_id(&parsed.id, file_stem)?;
    let id = canonical_id_or_warn(&parsed.id, file, diagnostics);
    let mut warn = |message: String| {
        report(
            diagnostics,
            &id,
            file,
            CanvasThemeDiagnosticLevel::Warning,
            message,
        )
    };

    let name = parsed.name.map(|field| match field {
        ThemeNameField::Plain(text) => CanvasThemeName {
            zh: text.clone(),
            en: text,
        },
        ThemeNameField::Localized { zh, en } => CanvasThemeName { zh, en },
    });
    if let Some(name) = &name {
        for text in [&name.zh, &name.en] {
            if text.chars().count() > MAX_NAME_CHARS || text.chars().any(char::is_control) {
                return Err(format!(
                    "name must be plain text of at most {MAX_NAME_CHARS} characters"
                ));
            }
        }
    }
    let i18n_key = match (source, parsed.i18n_key) {
        (CanvasThemeSource::Builtin, key) => key,
        (CanvasThemeSource::Vault, Some(_)) => {
            warn(
                "`i18n_key` is reserved for built-in themes and was ignored; use `name`"
                    .to_string(),
            );
            None
        }
        (CanvasThemeSource::Vault, None) => None,
    };

    let mut tokens = BTreeMap::new();
    for (key, value) in parsed.tokens {
        let Some(kind) = token_kind(&key) else {
            warn(format!("unknown token `{key}` was ignored"));
            continue;
        };
        let value = match value {
            serde_yaml::Value::Null => None,
            serde_yaml::Value::String(text) => Some(text),
            serde_yaml::Value::Number(number) => Some(number.to_string()),
            _ => return Err(format!("token `{key}` must be a string or a number")),
        };
        tokens.insert(key.clone(), check_token(&key, kind, value)?);
    }
    let mut modules = BTreeMap::new();
    let mut module_params = BTreeMap::new();
    let mut declared = BTreeMap::new();
    for (slot, entry) in parsed.modules {
        match entry {
            ModuleEntryField::Id(module) => {
                declared.insert(slot, module);
            }
            ModuleEntryField::Configured(_) if slot == "sdf_world" => {
                return Err("`sdf_world` takes a world name, not params".to_string());
            }
            ModuleEntryField::Configured(configured) => {
                if !MODULE_SLOTS.contains(&slot.as_str()) {
                    warn(format!("unknown module slot `{slot}` was ignored"));
                    continue;
                }
                let params = check_module_params(&slot, configured.params)?;
                if !params.is_empty() {
                    module_params.insert(slot.clone(), params);
                }
                if let Some(module) = configured.module {
                    declared.insert(slot, module);
                }
            }
        }
    }
    if let Some(world) = declared.remove("sdf_world") {
        let Some((_, preset)) = SDF_WORLD_PRESETS.iter().find(|(name, _)| *name == world) else {
            let worlds: Vec<&str> = SDF_WORLD_PRESETS.iter().map(|(name, _)| *name).collect();
            return Err(format!(
                "`sdf_world: {world}` must be one of {}",
                worlds.join(", ")
            ));
        };
        for (slot, module) in SDF_WORLD_SLOTS.iter().zip(preset) {
            declared
                .entry((*slot).to_string())
                .or_insert_with(|| (*module).to_string());
        }
    }
    for (slot, module) in declared {
        if !MODULE_SLOTS.contains(&slot.as_str()) {
            warn(format!("unknown module slot `{slot}` was ignored"));
            continue;
        }
        if !is_slug(&module) {
            return Err(format!(
                "module `{slot}` must be a lower-case id, got `{module}`"
            ));
        }
        modules.insert(slot, module);
    }
    if parsed.fx.is_some() {
        warn("`fx` is no longer used: no canvas pass draws bloom or depth of field".to_string());
    }
    let extends = parsed
        .extends
        .map(|parent| canonical_canvas_theme_id(parent.trim()).to_string());
    Ok(Some(ThemeLayer {
        id,
        file: file.to_string(),
        source,
        extends,
        name,
        i18n_key,
        tokens,
        modules,
        module_params,
    }))
}

/// How far a migrated legacy accent moves towards white for `accent.core` (the built-ins' ratio).
const LEGACY_ACCENT_CORE_MIX: f64 = 0.4;

/// Maps a modified legacy file onto schema 1, keeping the ground.
///
/// A file with a built-in's id (or former id) overrides that built-in. Its edge colors were the old
/// offscreen wgpu renderer's, so only the ground changes. A file with its own id describes a whole
/// theme: it extends the built-in whose ground is nearest (its modules paint the 3D world), the
/// ground also sets the grid, and `positive_edge_color` becomes the accent when it stays clear of the
/// status colors. `negative_edge_color` is always dropped: negative edges use the `falsified` color.
fn migrate_legacy(
    legacy: LegacyThemeFileV0,
    file_stem: &str,
    file: &str,
    diagnostics: &mut Vec<CanvasThemeDiagnostic>,
) -> Result<ThemeLayer, String> {
    check_id(&legacy.id, file_stem)?;
    let id = canonical_id_or_warn(&legacy.id, file, diagnostics);
    let ground = check_token(
        "canvas.ground",
        TokenKind::Hex,
        Some(legacy.background_color),
    )?
    .unwrap_or_default();
    let mut tokens = BTreeMap::from([("canvas.ground".to_string(), Some(ground.clone()))]);

    let overrides_builtin = BUILTIN_THEME_FILES
        .iter()
        .any(|(builtin, _)| *builtin == id);
    let (parent, mapping) = if overrides_builtin {
        (
            id.clone(),
            "`background_color` now sets `canvas.ground` and the edge colors were ignored"
                .to_string(),
        )
    } else {
        let parent = nearest_builtin_by_ground(&ground);
        tokens.insert(
            "canvas.grid".to_string(),
            mix_hex(&ground, "#FFFFFF", GRID_GROUND_MIX),
        );
        let accent = match legacy.positive_edge_color.map(legacy_accent) {
            Some(Ok(accent)) => {
                tokens.insert(
                    "accent.core".to_string(),
                    mix_hex(&accent, "#FFFFFF", LEGACY_ACCENT_CORE_MIX),
                );
                tokens.insert("accent.primary".to_string(), Some(accent));
                "`positive_edge_color` sets `accent.primary`".to_string()
            }
            Some(Err(why)) => format!("`positive_edge_color` was ignored ({why})"),
            None => format!("the accent is `{parent}`'s"),
        };
        let mapping = format!(
            "extends `{parent}` (the nearest ground), `background_color` sets `canvas.ground` and \
             `canvas.grid`, {accent}, and `negative_edge_color` was ignored (negative edges use the \
             `falsified` status color)"
        );
        (parent, mapping)
    };
    report(
        diagnostics,
        &id,
        file,
        CanvasThemeDiagnosticLevel::Warning,
        format!(
            "legacy theme file (no `schema`): {mapping}; rewrite it as a schema 1 file to silence \
             this warning"
        ),
    );

    let name = legacy.name.map(|text| CanvasThemeName {
        zh: text.clone(),
        en: text,
    });
    Ok(ThemeLayer {
        id,
        file: file.to_string(),
        source: CanvasThemeSource::Vault,
        extends: Some(parent),
        name,
        i18n_key: None,
        tokens,
        modules: BTreeMap::new(),
        module_params: BTreeMap::new(),
    })
}

/// A legacy `positive_edge_color` as `accent.primary`, or why it cannot be one.
fn legacy_accent(color: String) -> Result<String, String> {
    let accent = check_token("accent.primary", TokenKind::Hex, Some(color))?.unwrap_or_default();
    check_accent_separation(&accent)?;
    Ok(accent)
}

/// The built-in whose `canvas.ground` is nearest to `ground` in OKLab (the first one on a tie).
fn nearest_builtin_by_ground(ground: &str) -> String {
    let layers = builtin_layers(&mut Vec::new());
    let target = oklab(ground);
    BUILTIN_THEME_FILES
        .iter()
        .filter_map(|(id, _)| {
            let builtin_ground = layers.get(*id)?.tokens.get("canvas.ground")?.as_deref()?;
            Some((delta_e(target?, oklab(builtin_ground)?), *id))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map_or(DEFAULT_CANVAS_THEME_ID, |(_, id)| id)
        .to_string()
}

/// The canonical id for a file's `id`, with a warning when the file still uses a former id.
fn canonical_id_or_warn(
    id: &str,
    file: &str,
    diagnostics: &mut Vec<CanvasThemeDiagnostic>,
) -> String {
    let canonical = canonical_canvas_theme_id(id);
    if canonical != id {
        report(
            diagnostics,
            canonical,
            file,
            CanvasThemeDiagnosticLevel::Warning,
            format!(
                "theme `{id}` is now called `{canonical}`; the file still applies to it, rename it \
                 to `{canonical}.yml` with `id: {canonical}`"
            ),
        );
    }
    canonical.to_string()
}

fn resolve_or_report(
    layer: &ThemeLayer,
    builtins: &BTreeMap<String, ThemeLayer>,
    vault: &BTreeMap<String, ThemeLayer>,
    diagnostics: &mut Vec<CanvasThemeDiagnostic>,
) -> Option<ResolvedCanvasTheme> {
    match resolve_layer(layer, builtins, vault) {
        Ok(theme) => Some(theme),
        Err(message) => {
            report(
                diagnostics,
                &layer.id,
                &layer.file,
                CanvasThemeDiagnosticLevel::Error,
                message,
            );
            None
        }
    }
}

/// Merges `layer` over its `extends` chain and checks the result is complete and readable.
fn resolve_layer(
    layer: &ThemeLayer,
    builtins: &BTreeMap<String, ThemeLayer>,
    vault: &BTreeMap<String, ThemeLayer>,
) -> Result<ResolvedCanvasTheme, String> {
    let mut chain = vec![layer];
    let mut seen = HashSet::from([(layer.source, layer.id.clone())]);
    let mut current = layer;
    while let Some(parent_id) = &current.extends {
        if chain.len() > MAX_EXTENDS_DEPTH {
            return Err(format!(
                "`extends` chain is deeper than {MAX_EXTENDS_DEPTH} themes"
            ));
        }
        // A vault theme extends another vault theme of that id, or else the built-in. A vault file
        // that shares a built-in's id and extends that id replaces it on top of it.
        let parent = match current.source {
            CanvasThemeSource::Vault if *parent_id != current.id => {
                vault.get(parent_id).or_else(|| builtins.get(parent_id))
            }
            _ => builtins.get(parent_id),
        }
        .ok_or_else(|| format!("`extends: {parent_id}` names no theme"))?;
        if !seen.insert((parent.source, parent.id.clone())) {
            return Err(format!("`extends` forms a cycle through `{parent_id}`"));
        }
        chain.push(parent);
        current = parent;
    }

    let mut tokens = BTreeMap::new();
    let mut modules = BTreeMap::new();
    let mut module_params: BTreeMap<String, CanvasThemeModuleParams> = BTreeMap::new();
    for ancestor in chain.iter().rev() {
        tokens.extend(ancestor.tokens.clone());
        // Params belong to the module they were written for: a layer that switches a slot to another
        // module starts that slot's params over.
        for (slot, module) in &ancestor.modules {
            if modules.insert(slot.clone(), module.clone()).as_ref() != Some(module) {
                module_params.remove(slot);
            }
        }
        for (slot, params) in &ancestor.module_params {
            module_params
                .entry(slot.clone())
                .or_default()
                .extend(params.clone());
        }
    }
    for (slot, module) in MODULE_DEFAULTS {
        modules
            .entry(slot.to_string())
            .or_insert_with(|| module.to_string());
    }
    for (key, value) in SHARED_TOKEN_DEFAULTS {
        tokens
            .entry(key.to_string())
            .or_insert_with(|| Some(value.to_string()));
    }
    for (key, from, towards, amount) in DERIVED_TOKENS {
        if tokens.contains_key(key) {
            continue;
        }
        if let Some(Some(base)) = tokens.get(from) {
            let derived = mix_hex(base, towards, amount);
            tokens.insert(key.to_string(), derived);
        }
    }

    let missing: Vec<String> = TOKEN_KINDS
        .iter()
        .filter(|(key, _)| !tokens.contains_key(*key))
        .map(|(key, _)| format!("token `{key}`"))
        .chain(
            MODULE_SLOTS
                .iter()
                .filter(|slot| !modules.contains_key(**slot))
                .map(|slot| format!("module `{slot}`")),
        )
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "missing {} (add `extends: <theme>` to inherit them)",
            missing.join(", ")
        ));
    }
    for (key, kind) in TOKEN_KINDS {
        if kind != TokenKind::OptionalColor && tokens.get(key).is_some_and(Option::is_none) {
            return Err(format!("token `{key}` cannot be null"));
        }
    }

    let accent = tokens
        .get("accent.primary")
        .and_then(|value| value.as_deref())
        .unwrap_or_default();
    check_accent_separation(accent)?;
    check_status_separation("tier.principle", token_value(&tokens, "tier.principle"))?;
    check_ink_contrast(&tokens)?;
    let branch_palette = resolve_branch_palette(&tokens)?;

    let module = |slot: &str| modules.get(slot).cloned().unwrap_or_default();
    Ok(ResolvedCanvasTheme {
        id: layer.id.clone(),
        name: layer.name.clone().unwrap_or_else(|| CanvasThemeName {
            zh: layer.id.clone(),
            en: layer.id.clone(),
        }),
        i18n_key: layer.i18n_key.clone(),
        aliases: THEME_ID_ALIASES
            .iter()
            .filter(|(_, current)| *current == layer.id)
            .map(|(former, _)| (*former).to_string())
            .collect(),
        source: layer.source,
        tokens,
        modules: CanvasThemeModules {
            backdrop3d: module("backdrop3d"),
            territory3d: module("territory3d"),
            sculpture3d: module("sculpture3d"),
            mesh_family: module("mesh_family"),
            territory_props: module("territory_props"),
            edge: module("edge"),
            backdrop2d: module("backdrop2d"),
            card: module("card"),
        },
        module_params,
        branch_palette,
    })
}

fn report(
    diagnostics: &mut Vec<CanvasThemeDiagnostic>,
    theme_id: &str,
    file: &str,
    level: CanvasThemeDiagnosticLevel,
    message: String,
) {
    diagnostics.push(CanvasThemeDiagnostic {
        theme_id: theme_id.to_string(),
        file: file.to_string(),
        level,
        message,
    });
}

fn is_slug(text: &str) -> bool {
    let mut chars = text.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

fn check_id(id: &str, file_stem: &str) -> Result<(), String> {
    if !is_slug(id) || id.len() > MAX_ID_CHARS {
        return Err(format!(
            "id `{id}` must be lower-case letters, digits, `-` or `_`, at most {MAX_ID_CHARS} characters"
        ));
    }
    if id != file_stem {
        return Err(format!(
            "id `{id}` must match the file name `{file_stem}.yml`"
        ));
    }
    Ok(())
}

fn token_kind(key: &str) -> Option<TokenKind> {
    TOKEN_KINDS
        .iter()
        .find(|(name, _)| *name == key)
        .map(|(_, kind)| *kind)
}

fn check_token(
    key: &str,
    kind: TokenKind,
    value: Option<String>,
) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return if kind == TokenKind::OptionalColor {
            Ok(None)
        } else {
            Err(format!("token `{key}` cannot be null"))
        };
    };
    let text = raw.trim();
    let normalized = match kind {
        TokenKind::Hex => normalize_hex(text, false),
        TokenKind::Color | TokenKind::OptionalColor => {
            normalize_hex(text, true).or_else(|| check_rgb_function(text))
        }
        TokenKind::Palette => normalize_palette(text),
        TokenKind::Number => normalize_number_token(key, text),
    };
    normalized.map(Some).ok_or_else(|| {
        let expected = match kind {
            TokenKind::Hex => "`#RGB` or `#RRGGBB`".to_string(),
            TokenKind::Number => {
                let (min, max) = number_token_range(key);
                format!("a number from {min} to {max}")
            }
            TokenKind::Palette => format!("`auto` or {BRANCH_PALETTE_SIZE} hex colors"),
            TokenKind::Color | TokenKind::OptionalColor => {
                "a hex color or a numeric `rgb()` / `rgba()`".to_string()
            }
        };
        format!("token `{key}` must be {expected}, got `{text}`")
    })
}

fn number_token_range(key: &str) -> (f64, f64) {
    NUMBER_TOKEN_RANGES
        .iter()
        .find(|(name, _, _)| *name == key)
        .map_or((0.0, 1.0), |&(_, min, max)| (min, max))
}

/// A number in the token's range, rounded to 3 decimals and written without trailing zeros.
fn normalize_number_token(key: &str, text: &str) -> Option<String> {
    let value: f64 = text.parse().ok().filter(|value: &f64| value.is_finite())?;
    let (min, max) = number_token_range(key);
    (min..=max)
        .contains(&value)
        .then(|| format!("{}", (value * 1000.0).round() / 1000.0))
}

/// `auto`, or exactly [`BRANCH_PALETTE_SIZE`] hex colors separated by spaces or commas.
fn normalize_palette(text: &str) -> Option<String> {
    if text == "auto" {
        return Some(text.to_string());
    }
    let colors = text
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|part| !part.is_empty())
        .map(|part| normalize_hex(part, false))
        .collect::<Option<Vec<_>>>()?;
    (colors.len() == BRANCH_PALETTE_SIZE).then(|| colors.join(" "))
}

/// Upper-case `#RRGGBB` (or `#RRGGBBAA` when `allow_alpha`) for a well-formed hex color.
fn normalize_hex(text: &str, allow_alpha: bool) -> Option<String> {
    let digits = text.strip_prefix('#')?;
    if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let expanded = match digits.len() {
        3 => digits.chars().flat_map(|c| [c, c]).collect(),
        6 => digits.to_string(),
        8 if allow_alpha => digits.to_string(),
        _ => return None,
    };
    Some(format!("#{}", expanded.to_ascii_uppercase()))
}

/// `rgb(r, g, b)` / `rgba(r, g, b, a)` with 0–255 integer channels and a 0–1 decimal alpha,
/// returned unchanged (only digits, `.`, `,` and spaces can follow the function name).
fn check_rgb_function(text: &str) -> Option<String> {
    let (inner, has_alpha) = if let Some(rest) = text.strip_prefix("rgba(") {
        (rest.strip_suffix(')')?, true)
    } else {
        (text.strip_prefix("rgb(")?.strip_suffix(')')?, false)
    };
    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    if parts.len() != if has_alpha { 4 } else { 3 } {
        return None;
    }
    for channel in &parts[..3] {
        if channel.is_empty()
            || !channel.chars().all(|c| c.is_ascii_digit())
            || channel.parse::<u16>().ok()? > 255
        {
            return None;
        }
    }
    if has_alpha {
        let alpha = parts[3];
        if alpha.is_empty() || !alpha.chars().all(|c| c.is_ascii_digit() || c == '.') {
            return None;
        }
        if !(0.0..=1.0).contains(&alpha.parse::<f64>().ok()?) {
            return None;
        }
    }
    Some(text.to_string())
}

/// Keeps the accent from reading as a node status (`docs/modules/canvas-themes.md` §6.2).
fn check_accent_separation(accent_hex: &str) -> Result<(), String> {
    check_status_separation("accent.primary", accent_hex)
}

/// Keeps a theme color (`accent.primary`, `tier.principle`) from reading as a node status (§6.2).
fn check_status_separation(token: &str, hex: &str) -> Result<(), String> {
    let color = oklab(hex).ok_or_else(|| format!("token `{token}` is not a hex color"))?;
    for (status, status_hex) in STATUS_COLORS {
        let Some(other) = oklab(status_hex) else {
            continue;
        };
        if delta_e(color, other) < MIN_ACCENT_STATUS_DELTA_E
            || hue_gap(color, other) < MIN_ACCENT_STATUS_HUE_GAP
        {
            return Err(format!(
                "`{token}` {hex} reads too close to the `{status}` status color {status_hex} \
                 (needs ΔE ≥ {MIN_ACCENT_STATUS_DELTA_E} and ≥ {MIN_ACCENT_STATUS_HUE_GAP}° of hue)"
            ));
        }
    }
    Ok(())
}

fn token_value<'a>(tokens: &'a BTreeMap<String, Option<String>>, key: &str) -> &'a str {
    tokens
        .get(key)
        .and_then(|value| value.as_deref())
        .unwrap_or_default()
}

/// Keeps card text readable on the theme's card surface (§6.2).
fn check_ink_contrast(tokens: &BTreeMap<String, Option<String>>) -> Result<(), String> {
    let card = token_value(tokens, "surface.card");
    for (ink, min) in MIN_INK_CONTRAST {
        let ink_hex = token_value(tokens, ink);
        let ratio = contrast_ratio(ink_hex, card)
            .ok_or_else(|| format!("token `{ink}` is not a hex color"))?;
        if ratio < min {
            return Err(format!(
                "`{ink}` {ink_hex} on `surface.card` {card} has a contrast of {ratio:.1}:1 (needs ≥ {min}:1)"
            ));
        }
    }
    Ok(())
}

/// The branch colors for `branch.palette` (§6.3): `auto` picks hues away from the statuses, the
/// principle tier and the accent; an explicit list is checked against the same colors. Each accent's
/// hue then gives its text and card tints.
fn resolve_branch_palette(
    tokens: &BTreeMap<String, Option<String>>,
) -> Result<Vec<CanvasThemeBranchSwatch>, String> {
    let mut reserved: Vec<(&str, &str)> = STATUS_COLORS.to_vec();
    reserved.push(("tier.principle", token_value(tokens, "tier.principle")));
    reserved.push(("accent.primary", token_value(tokens, "accent.primary")));
    let reserved: Vec<(&str, &str, Lab)> = reserved
        .into_iter()
        .filter_map(|(name, hex)| oklab(hex).map(|lab| (name, hex, lab)))
        .collect();

    let accents: Vec<(String, Lab)> = match token_value(tokens, "branch.palette") {
        "auto" => {
            let reserved_gaps: Vec<(Lab, f64)> = reserved
                .iter()
                .map(|(name, _, lab)| {
                    let is_status = STATUS_COLORS.iter().any(|(status, _)| status == name);
                    let gap = if is_status {
                        AUTO_BRANCH_STATUS_HUE_GAP
                    } else {
                        MIN_BRANCH_HUE_GAP
                    };
                    (*lab, gap)
                })
                .collect();
            auto_branch_hues(&reserved_gaps, BRANCH_PALETTE_SIZE)
                .into_iter()
                .map(|hue| oklch_hex(BRANCH_ACCENT_LC.0, BRANCH_ACCENT_LC.1, hue))
                .filter_map(|hex| oklab(&hex).map(|lab| (hex, lab)))
                .collect()
        }
        list => {
            let accents: Vec<(String, Lab)> = list
                .split(' ')
                .filter_map(|hex| oklab(hex).map(|lab| (hex.to_string(), lab)))
                .collect();
            check_branch_accents(&accents, &reserved)?;
            accents
        }
    };
    Ok(accents
        .iter()
        .map(|(accent, lab)| {
            let hue = hue_degrees(*lab);
            let tint = |(lightness, chroma): (f64, f64)| oklch_hex(lightness, chroma, hue);
            CanvasThemeBranchSwatch {
                accent: accent.clone(),
                text: tint(BRANCH_TEXT_LC),
                surface_tint: tint(BRANCH_SURFACE_LC),
                header_tint: tint(BRANCH_HEADER_LC),
            }
        })
        .collect())
}

fn check_branch_accents(
    accents: &[(String, Lab)],
    reserved: &[(&str, &str, Lab)],
) -> Result<(), String> {
    for (index, (hex, lab)) in accents.iter().enumerate() {
        for (name, other_hex, other) in reserved {
            if delta_e(*lab, *other) < MIN_BRANCH_DELTA_E
                || hue_gap(*lab, *other) < MIN_BRANCH_HUE_GAP
            {
                return Err(format!(
                    "`branch.palette` color {hex} reads too close to `{name}` {other_hex} \
                     (needs ΔE ≥ {MIN_BRANCH_DELTA_E} and ≥ {MIN_BRANCH_HUE_GAP}° of hue)"
                ));
            }
        }
        for (other_hex, other) in &accents[index + 1..] {
            if delta_e(*lab, *other) < MIN_BRANCH_PAIR_DELTA_E {
                return Err(format!(
                    "`branch.palette` colors {hex} and {other_hex} are too close to tell apart \
                     (needs ΔE ≥ {MIN_BRANCH_PAIR_DELTA_E})"
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn vault_with(files: &[(&str, &str)]) -> TempDir {
        let tmp = TempDir::new().expect("tempdir");
        let dir = themes_dir(tmp.path());
        fs::create_dir_all(&dir).expect("themes dir");
        for (name, body) in files {
            fs::write(dir.join(name), body).expect("write theme");
        }
        tmp
    }

    fn errors_for<'a>(catalog: &'a CanvasThemeCatalog, id: &str) -> Vec<&'a str> {
        catalog
            .diagnostics
            .iter()
            .filter(|d| d.theme_id == id && d.level == CanvasThemeDiagnosticLevel::Error)
            .map(|d| d.message.as_str())
            .collect()
    }

    const MY_NIGHT: &str = r##"schema: 1
id: my-night
extends: maquette
name: { zh: 我的夜色, en: My Night }
tokens:
  accent.primary: "#7aa2f7"
modules:
  sdf_world: oasis
"##;

    #[test]
    fn builtins_resolve_in_cycle_order_without_diagnostics() {
        let catalog = CanvasThemeCatalog::builtin();
        let ids: Vec<&str> = catalog.themes.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["studio", "cosmos", "sky", "metropolis", "oasis"]);
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let cosmos = catalog.resolve_or_default("cosmos");
        assert_eq!(cosmos.token("accent.primary"), "#5AB8F5");
        assert_eq!(cosmos.token("surface.card"), "#11151D");
        assert_eq!(cosmos.tokens["caption.pillStroke"], None);
        assert_eq!(cosmos.i18n_key.as_deref(), Some("theme.cosmos"));
        assert_eq!(cosmos.modules.backdrop3d, "starchart");
        assert_eq!(cosmos.modules.territory3d, "indigo");
        assert_eq!(cosmos.modules.sculpture3d, "orrery");
        let edges: Vec<&str> = catalog
            .themes
            .iter()
            .map(|t| t.modules.edge.as_str())
            .collect();
        assert_eq!(edges, ["solid", "filament", "ribbon", "packet", "solid"]);
        for theme in &catalog.themes {
            assert!(
                TOKEN_KINDS
                    .iter()
                    .all(|(key, _)| theme.tokens.contains_key(*key)),
                "{} lists every token itself",
                theme.id
            );
        }
        assert_eq!(
            catalog.resolve_or_default("no-such-theme").id,
            DEFAULT_CANVAS_THEME_ID
        );
    }

    #[test]
    fn untouched_legacy_files_are_skipped() {
        let names = [
            "maquette.yml",
            "glass.yml",
            "tabletop.yml",
            "terrain.yml",
            "tva_timeline.yml",
            "blueprint_cad.yml",
            "outer_wilds_stars.yml",
        ];
        let files: Vec<(&str, &str)> = names
            .into_iter()
            .zip(templates::LEGACY_V0_THEME_TEMPLATES)
            .collect();
        let tmp = vault_with(&files);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert_eq!(catalog.themes, CanvasThemeCatalog::builtin().themes);
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        assert_eq!(
            CanvasThemeCatalog::load(TempDir::new().unwrap().path()).themes,
            catalog.themes
        );
    }

    #[test]
    fn an_edited_legacy_file_is_migrated_over_its_builtin() {
        let edited = templates::THEME_MAQUETTE_YML.replace("#121214", "#101820");
        let tmp = vault_with(&[("maquette.yml", &edited)]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let cosmos = catalog.resolve_or_default("maquette");
        assert_eq!(
            cosmos.id, "cosmos",
            "the legacy id is a former id of cosmos"
        );
        assert_eq!(cosmos.source, CanvasThemeSource::Vault);
        assert_eq!(cosmos.token("canvas.ground"), "#101820");
        assert_eq!(
            cosmos.token("accent.primary"),
            "#5AB8F5",
            "legacy edge colors are not mapped"
        );
        assert_eq!(
            cosmos.token("surface.deck"),
            "#161B25",
            "the rest is inherited"
        );
        assert_eq!(
            catalog.themes[1].id, "cosmos",
            "an override keeps its built-in position"
        );
        assert!(catalog.diagnostics.iter().any(|d| d.theme_id == "cosmos"
            && d.level == CanvasThemeDiagnosticLevel::Warning
            && d.message.contains("legacy")));
    }

    #[test]
    fn a_legacy_file_with_its_own_id_extends_the_nearest_ground_and_keeps_its_accent() {
        // Edited legacy v0 theme files with non-built-in ids.
        let blueprint = "id: \"blueprint_cad\"\nname: \"Custom Architectural Blueprint\"\nbackground_color: \"#0F2537\"\npositive_edge_color: \"#38BDF8\"\nnegative_edge_color: \"#FB7185\"\n";
        let timeline = "id: \"tva_timeline\"\nname: \"Custom Sacred Timeline\"\nbackground_color: \"#0A0B0E\"\npositive_edge_color: \"#F5A623\"\nnegative_edge_color: \"#FF3B30\"\n";
        let tmp = vault_with(&[
            ("blueprint_cad.yml", blueprint),
            ("tva_timeline.yml", timeline),
        ]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let [blueprint, timeline, sky, studio] = ["blueprint_cad", "tva_timeline", "sky", "studio"]
            .map(|id| {
                catalog
                    .get(id)
                    .unwrap_or_else(|| panic!("{id}: {:?}", catalog.diagnostics))
            });

        assert_eq!(blueprint.modules, sky.modules, "sky has the nearest ground");
        assert_eq!(blueprint.token("canvas.ground"), "#0F2537");
        assert_eq!(blueprint.token("canvas.grid"), "#1D3243");
        assert_eq!(blueprint.token("accent.primary"), "#38BDF8");
        assert_eq!(blueprint.token("accent.core"), "#88D7FB");
        assert_eq!(blueprint.token("surface.card"), sky.token("surface.card"));

        assert_eq!(
            timeline.modules, studio.modules,
            "studio has the nearest ground"
        );
        assert_eq!(
            timeline.token("accent.primary"),
            studio.token("accent.primary"),
            "an amber accent would read as the stale status"
        );
        assert!(catalog
            .diagnostics
            .iter()
            .any(|d| d.theme_id == "tva_timeline"
                && d.level == CanvasThemeDiagnosticLevel::Warning
                && d.message.contains("`stale`")));
    }

    #[test]
    fn module_params_follow_their_module_along_extends() {
        let base = "schema: 1\nid: dune\nextends: oasis\ntokens:\n  motion.transitionSec: \"0.80\"\nmodules:\n  territory3d:\n    params: { deckOpacity: 0.4, top: \"#abc\" }\n  edge: { use: ribbon, params: { ribbonWidth: 9 } }\n";
        let same_module = "schema: 1\nid: dune-night\nextends: dune\nmodules:\n  territory3d: { use: sandstone, params: { deckOpacity: 0.5 } }\n";
        let other_module =
            "schema: 1\nid: dune-slate\nextends: dune\nmodules:\n  territory3d: slate\n";
        let tmp = vault_with(&[
            ("dune.yml", base),
            ("dune-night.yml", same_module),
            ("dune-slate.yml", other_module),
        ]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let [dune, night, slate] = ["dune", "dune-night", "dune-slate"]
            .map(|id| catalog.get(id).unwrap_or_else(|| panic!("{id}")));

        assert_eq!(dune.token("motion.transitionSec"), "0.8");
        assert_eq!(
            dune.modules.territory3d, "sandstone",
            "params alone keep the module"
        );
        assert_eq!(
            dune.module_params["territory3d"]["top"],
            CanvasThemeParam::Color("#AABBCC".to_string())
        );
        assert_eq!(
            dune.module_params["edge"]["ribbonWidth"],
            CanvasThemeParam::Number(9.0)
        );
        assert_eq!(
            night.module_params["territory3d"],
            BTreeMap::from([
                ("deckOpacity".to_string(), CanvasThemeParam::Number(0.5)),
                (
                    "top".to_string(),
                    CanvasThemeParam::Color("#AABBCC".to_string())
                ),
            ]),
            "the same module merges params"
        );
        assert!(
            !slate.module_params.contains_key("territory3d"),
            "another module starts over"
        );
        assert_eq!(
            slate.module_params["edge"]["ribbonWidth"],
            CanvasThemeParam::Number(9.0)
        );
        assert!(
            catalog
                .get("cosmos")
                .expect("cosmos")
                .module_params
                .is_empty(),
            "the built-ins set no params"
        );
    }

    #[test]
    fn a_vault_theme_extends_a_builtin_and_follows_the_builtins() {
        let tmp = vault_with(&[("my-night.yml", MY_NIGHT)]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let night = catalog.themes.last().expect("theme");
        assert_eq!(night.id, "my-night");
        assert_eq!(night.source, CanvasThemeSource::Vault);
        assert_eq!(
            night.name,
            CanvasThemeName {
                zh: "我的夜色".into(),
                en: "My Night".into()
            }
        );
        assert_eq!(night.i18n_key, None);
        assert_eq!(night.token("accent.primary"), "#7AA2F7");
        assert_eq!(night.token("canvas.ground"), "#0B0E15");
        // `sdf_world: oasis` expands to the oasis world's three WebGL modules
        assert_eq!(night.modules.backdrop3d, "flagstone");
        assert_eq!(night.modules.territory3d, "sandstone");
        assert_eq!(night.modules.sculpture3d, "obelisk");
        assert_eq!(night.modules.mesh_family, "plaster");
    }

    #[test]
    fn a_file_with_the_retired_fx_still_loads_with_a_warning() {
        let tmp = vault_with(&[(
            "dusk.yml",
            "schema: 1\nid: dusk\nextends: studio\nfx:\n  bloom: 4\n  dof: 0.2\n",
        )]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert_eq!(
            catalog.get("dusk").map(|t| t.source),
            Some(CanvasThemeSource::Vault)
        );
        assert!(catalog.diagnostics.iter().any(|d| d.theme_id == "dusk"
            && d.level == CanvasThemeDiagnosticLevel::Warning
            && d.message.contains("`fx` is no longer used")));
    }

    #[test]
    fn a_vault_file_can_replace_a_builtin_on_top_of_it() {
        let tmp = vault_with(&[(
            "sky.yml",
            "schema: 1\nid: sky\nextends: sky\ntokens:\n  canvas.ground: \"#000\"\n",
        )]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let sky = catalog.resolve_or_default("sky");
        assert_eq!(catalog.themes[2].id, "sky");
        assert_eq!(sky.token("canvas.ground"), "#000000");
        assert_eq!(sky.token("accent.primary"), "#5CCB8F");
        assert_eq!(sky.i18n_key, None, "a replacement names itself");
        assert_eq!(sky.aliases, ["glass"], "it still answers to the former id");
    }

    #[test]
    fn broken_files_are_reported_and_keep_the_builtin() {
        let cases: [(&str, &str, &str); 20] = [
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  accent.primary: \"#F5A00C\"\n", "stale"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  tier.principle: \"#E8A33C\"\n", "`tier.principle` #E8A33C reads too close to the `stale`"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  canvas.ground: \"red; background: url(x)\"\n", "must be"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  caption.pillFill: \"rgba(1, 2, 3, 0.5); x\"\n", "must be"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  caption.pillFill: \"rgba(1, 2, 300, 0.5)\"\n", "must be"),
            ("sky", "schema: 1\nid: sky\ntokens:\n  canvas.ground: \"#000000\"\n", "missing"),
            ("sky", "schema: 1\nid: sky\nextends: nope\n", "names no theme"),
            ("sky", "schema: 2\nid: sky\nextends: sky\n", "unsupported schema"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ncolour: x\n", "schema 1 theme file"),
            ("sky", "schema: 1\nid: other\nextends: sky\n", "file name"),
            ("sky", "schema: 1\nid: sky\nextends: sky\nmodules:\n  backdrop3d: \"Cos mos\"\n", "lower-case id"),
            ("sky", "schema: 1\nid: sky\nextends: sky\nmodules:\n  sdf_world: nebula\n", "must be one of"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  branch.palette: \"#F59E0B #3BC693 #00C4D0 #90A3FF #C391EE #E685C3\"\n", "`stale`"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  branch.palette: \"#3BC693 #00C4D0\"\n", "6 hex colors"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  surface.card: \"#8A8A8A\"\n", "contrast"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  motion.transitionSec: 5\n", "number from 0.1 to 2"),
            ("sky", "schema: 1\nid: sky\nextends: sky\ntokens:\n  material.accentMix: [1]\n", "string or a number"),
            ("sky", "schema: 1\nid: sky\nextends: sky\nmodules:\n  sdf_world: { params: { a: 1 } }\n", "world name"),
            ("sky", "schema: 1\nid: sky\nextends: sky\nmodules:\n  territory3d: { use: slate, params: { Top: 1 } }\n", "camelCase"),
            ("sky", "schema: 1\nid: sky\nextends: sky\nmodules:\n  territory3d: { module: slate }\n", "schema 1 theme file"),
        ];
        for (id, body, expected) in cases {
            let tmp = vault_with(&[(&format!("{id}.yml"), body)]);
            let catalog = CanvasThemeCatalog::load(tmp.path());
            let errors = errors_for(&catalog, id);
            assert!(
                errors.iter().any(|message| message.contains(expected)),
                "expected an error containing `{expected}` for:\n{body}\ngot {:?}",
                catalog.diagnostics
            );
            assert_eq!(
                catalog.resolve_or_default(id).source,
                CanvasThemeSource::Builtin
            );
        }
    }

    #[test]
    fn former_builtin_ids_select_the_renamed_themes() {
        let catalog = CanvasThemeCatalog::builtin();
        for (former, current) in THEME_ID_ALIASES {
            assert_eq!(catalog.get(former).map(|t| t.id.as_str()), Some(current));
            assert_eq!(catalog.resolve_or_default(former).id, current);
            assert_eq!(catalog.get(current).expect("theme").aliases, [former]);
        }
        assert!(catalog.get("studio").expect("studio").aliases.is_empty());

        // A schema 1 file saved under a former id still overrides the renamed built-in.
        let tmp = vault_with(&[(
            "glass.yml",
            "schema: 1\nid: glass\nextends: glass\ntokens:\n  canvas.ground: \"#000\"\n",
        )]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let sky = catalog.resolve_or_default("glass");
        assert_eq!(sky.id, "sky");
        assert_eq!(sky.source, CanvasThemeSource::Vault);
        assert_eq!(sky.token("canvas.ground"), "#000000");
        assert_eq!(sky.token("accent.primary"), "#5CCB8F");
        assert_eq!(catalog.themes[2].id, "sky");
        assert!(catalog.diagnostics.iter().any(|d| d.theme_id == "sky"
            && d.level == CanvasThemeDiagnosticLevel::Warning
            && d.message.contains("now called `sky`")));
    }

    #[test]
    fn tokens_added_later_are_derived_for_a_complete_older_file() {
        let body = r##"schema: 1
id: standalone
name: Standalone
tokens:
  canvas.ground: "#101010"
  accent.primary: "#7AA2F7"
  accent.core: "#9AB8FF"
  surface.wall: "#202020"
  surface.wallPrinciple: "#202020"
  surface.deck: "#202020"
  surface.deckPrinciple: "#202020"
  surface.plate3d: "#181818"
  caption.pillFill: "rgba(24, 24, 24, 0.9)"
  caption.pillStroke: null
modules:
  sdf_world: studio
  mesh_family: plaster
  territory_props: none
"##;
        let tmp = vault_with(&[("standalone.yml", body)]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let theme = catalog.get("standalone").expect("standalone theme");
        assert_eq!(theme.token("surface.card"), "#181818");
        assert_eq!(theme.token("surface.cardRaised"), "#212121");
        assert_eq!(theme.token("canvas.grid"), "#1E1E1E");
        assert_eq!(theme.modules.backdrop3d, "dotgrid");
        assert_eq!(theme.modules.territory3d, "graphite");
        assert_eq!(theme.modules.sculpture3d, "plaster");
        assert_eq!(
            theme.modules.edge, "filament",
            "slots added later get their default"
        );
    }

    #[test]
    fn builtin_branch_palettes_follow_the_auto_rule() {
        let catalog = CanvasThemeCatalog::builtin();
        // `docs/modules/canvas-themes.md` §7.3
        let expected = [
            (
                "cosmos",
                [
                    "#A7B541", "#58C481", "#00C5C8", "#90A3FF", "#C391EE", "#DC89D5",
                ],
            ),
            (
                "sky",
                [
                    "#A7B541", "#00C1DE", "#41B6F8", "#81A7FF", "#B098FA", "#D48BDF",
                ],
            ),
            (
                "metropolis",
                [
                    "#99B94E", "#62C37A", "#00C7AB", "#00C3D3", "#2DB9F3", "#DC89D5",
                ],
            ),
            (
                "oasis",
                [
                    "#91BB54", "#52C585", "#34B8F5", "#71ACFF", "#9D9EFF", "#DC89D5",
                ],
            ),
            (
                "studio",
                [
                    "#A7B541", "#67C377", "#00C6B8", "#00BCEC", "#79A9FF", "#B995F6",
                ],
            ),
        ];
        for (id, accents) in expected {
            let theme = catalog.get(id).expect("theme");
            assert_eq!(theme.token("branch.palette"), "auto");
            let got: Vec<&str> = theme
                .branch_palette
                .iter()
                .map(|swatch| swatch.accent.as_str())
                .collect();
            assert_eq!(got, accents, "{id}");
            for swatch in &theme.branch_palette {
                let ratio = contrast_ratio(&swatch.text, &swatch.surface_tint).expect("hex");
                assert!(
                    ratio >= 7.0,
                    "{id}: branch text on its card tint is {ratio:.1}:1"
                );
            }
        }
    }

    #[test]
    fn an_explicit_branch_palette_and_ink_override_the_shared_base() {
        let tmp = vault_with(&[(
            "custom.yml",
            "schema: 1\nid: custom\nextends: cosmos\ntokens:\n  branch.palette: \"#95ba51, #3BC693 #00C4D0 #90A3FF #C391EE #E685C3\"\n  ink.muted: \"#B0ADA6\"\n",
        )]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let custom = catalog.get("custom").expect("custom theme");
        assert_eq!(
            custom.token("branch.palette"),
            "#95BA51 #3BC693 #00C4D0 #90A3FF #C391EE #E685C3"
        );
        assert_eq!(custom.branch_palette[0].accent, "#95BA51");
        assert_eq!(custom.token("ink.muted"), "#B0ADA6");
        assert_eq!(
            custom.token("tier.principle"),
            "#EDE8D9",
            "from the shared base"
        );
    }

    #[test]
    fn extends_cycles_and_reserved_fields_are_reported() {
        let tmp = vault_with(&[
            ("a.yml", "schema: 1\nid: a\nextends: b\n"),
            ("b.yml", "schema: 1\nid: b\nextends: a\n"),
            ("c.yml", "schema: 1\nid: c\nextends: maquette\ni18n_key: theme.glass\ntokens:\n  accent.secondary: \"#FFFFFF\"\n"),
        ]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(errors_for(&catalog, "a")
            .iter()
            .any(|m| m.contains("cycle")));
        assert!(errors_for(&catalog, "b")
            .iter()
            .any(|m| m.contains("cycle")));
        let c = catalog.get("c").expect("c loads despite warnings");
        assert_eq!(c.i18n_key, None);
        let warnings: Vec<&str> = catalog
            .diagnostics
            .iter()
            .filter(|d| d.theme_id == "c" && d.level == CanvasThemeDiagnosticLevel::Warning)
            .map(|d| d.message.as_str())
            .collect();
        assert!(warnings.iter().any(|m| m.contains("i18n_key")));
        assert!(warnings.iter().any(|m| m.contains("accent.secondary")));
    }

    #[test]
    fn revision_and_signature_follow_theme_file_changes() {
        let tmp = vault_with(&[("my-night.yml", MY_NIGHT)]);
        let first = CanvasThemeCatalog::load(tmp.path());
        let first_signature = themes_dir_signature(tmp.path());
        assert_eq!(
            CanvasThemeCatalog::load(tmp.path()).revision,
            first.revision
        );

        fs::write(
            themes_dir(tmp.path()).join("my-night.yml"),
            MY_NIGHT.replace("#7aa2f7", "#8BB4FF"),
        )
        .expect("rewrite");
        assert_ne!(themes_dir_signature(tmp.path()), first_signature);
        let second = CanvasThemeCatalog::load(tmp.path());
        assert_ne!(second.revision, first.revision);
        assert_eq!(
            second
                .resolve_or_default("my-night")
                .token("accent.primary"),
            "#8BB4FF"
        );
    }

    #[test]
    fn explicit_slots_win_over_the_sdf_world_shorthand() {
        let tmp = vault_with(&[(
            "mixed.yml",
            "schema: 1\nid: mixed\nextends: maquette\nmodules:\n  sdf_world: oasis\n  sculpture3d: orrery\n",
        )]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let mixed = catalog.get("mixed").expect("mixed theme");
        assert_eq!(mixed.modules.backdrop3d, "flagstone");
        assert_eq!(mixed.modules.territory3d, "sandstone");
        assert_eq!(mixed.modules.sculpture3d, "orrery");
    }

    /// The HUD keeps a copy of the built-ins for its first frame and the browser build; it is
    /// generated from the presets so the two never drift.
    #[test]
    fn hud_builtin_theme_copy_is_generated_from_the_presets() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/desktop/src/workbench/canvas/theme/builtinThemes.generated.ts");
        let json =
            serde_json::to_string_pretty(&CanvasThemeCatalog::builtin().themes).expect("json");
        let expected = format!(
            "// Generated from crates/keystave-core/assets/canvas-themes/*.yml; do not edit.\n\
             // Regenerate: KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme\n\
             import type {{ CanvasThemeManifest }} from \"./themeTypes.ts\";\n\n\
             export const BUILTIN_CANVAS_THEMES: readonly CanvasThemeManifest[] = {json};\n"
        );
        if std::env::var_os("KEYSTAVE_WRITE_GENERATED").is_some() {
            fs::write(&path, &expected).expect("write generated HUD themes");
        }
        let actual = fs::read_to_string(&path).unwrap_or_default();
        assert!(
            actual == expected,
            "{} is stale; regenerate it with `KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme`",
            path.display()
        );
    }
}
