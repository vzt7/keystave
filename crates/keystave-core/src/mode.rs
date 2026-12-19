use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::fs;
use std::path::Path;

use serde::de::{self, Deserializer, MapAccess, Visitor};
use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::format_versions::MODE_SCHEMA;

const CORE_MODE_YML: &str = include_str!("../assets/modes/_core.yml");
const UNIVERSAL_CORE_YML: &str = include_str!("../assets/modes/universal_core.yml");
const DECISION_OS_YML: &str = include_str!("../assets/modes/decision_os.yml");
const VENTURE_DECISION_YML: &str = include_str!("../assets/modes/venture_decision.yml");
const RESEARCH_INQUIRY_YML: &str = include_str!("../assets/modes/research_inquiry.yml");
const KNOWLEDGE_INQUIRY_YML: &str = include_str!("../assets/modes/knowledge_inquiry.yml");
const NARRATIVE_ENGINE_YML: &str = include_str!("../assets/modes/narrative_engine.yml");
const ADR_ARCHITECT_YML: &str = include_str!("../assets/modes/adr_architect.yml");

/// The built-in domain modes: `ModeSchema::builtin` knows them and `Vault::init` snapshots the
/// project's active mode to `.keystave/modes/<id>.yml`.
pub const BUILTIN_MODE_IDS: [&str; 7] = [
    "universal_core",
    "decision_os",
    "venture_decision",
    "research_inquiry",
    "knowledge_inquiry",
    "narrative_engine",
    "adr_architect",
];

const MAX_EXTENDS_DEPTH: usize = 4;

/// Normalizes a node `kind` token: trims ASCII and ideographic whitespace, folds fullwidth ASCII
/// (`U+FF01..=U+FF5E`) to standard ASCII, and lowercases ASCII letters.
pub fn normalize_kind_key(raw: &str) -> String {
    let trimmed = raw.trim_matches(|c: char| c.is_whitespace() || c == '\u{3000}');
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        let mapped = match ch as u32 {
            0xFF01..=0xFF5E => char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch),
            0x3000 => ' ',
            _ => ch,
        };
        out.push(mapped.to_ascii_lowercase());
    }
    out
}

/// Fixed engine-level semantic classes (`docs/standards/schemas-and-modes.md`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeClass {
    Evidence,
    Claim,
    Question,
    Option,
    Decision,
    Outcome,
    Goal,
    Principle,
    Unclassified,
}

impl NodeClass {
    pub const AUTHORED_CLASSES: [NodeClass; 8] = [
        NodeClass::Evidence,
        NodeClass::Claim,
        NodeClass::Question,
        NodeClass::Option,
        NodeClass::Decision,
        NodeClass::Outcome,
        NodeClass::Goal,
        NodeClass::Principle,
    ];

    pub const fn as_str(&self) -> &'static str {
        match self {
            NodeClass::Evidence => "evidence",
            NodeClass::Claim => "claim",
            NodeClass::Question => "question",
            NodeClass::Option => "option",
            NodeClass::Decision => "decision",
            NodeClass::Outcome => "outcome",
            NodeClass::Goal => "goal",
            NodeClass::Principle => "principle",
            NodeClass::Unclassified => "unclassified",
        }
    }

    pub fn parse_authored(raw: &str) -> Option<Self> {
        match normalize_kind_key(raw).as_str() {
            "evidence" => Some(NodeClass::Evidence),
            "claim" => Some(NodeClass::Claim),
            "question" => Some(NodeClass::Question),
            "option" => Some(NodeClass::Option),
            "decision" => Some(NodeClass::Decision),
            "outcome" => Some(NodeClass::Outcome),
            "goal" => Some(NodeClass::Goal),
            "principle" => Some(NodeClass::Principle),
            _ => None,
        }
    }

    pub fn parse_any(raw: &str) -> Self {
        Self::parse_authored(raw).unwrap_or(NodeClass::Unclassified)
    }

    pub const fn default_rank(&self) -> u8 {
        match self {
            NodeClass::Evidence => 1,
            NodeClass::Claim | NodeClass::Question | NodeClass::Unclassified => 2,
            NodeClass::Option => 3,
            NodeClass::Decision => 4,
            NodeClass::Outcome => 5,
            NodeClass::Principle | NodeClass::Goal => 6,
        }
    }

    /// Canonical ASCII ID prefix used when auto-generating `#<prefix>-...` node IDs.
    pub const fn id_prefix(&self) -> &'static str {
        match self {
            NodeClass::Evidence => "f",
            NodeClass::Claim => "c",
            NodeClass::Question => "q",
            NodeClass::Option => "o",
            NodeClass::Decision => "d",
            NodeClass::Outcome => "r",
            NodeClass::Goal => "g",
            NodeClass::Principle => "p",
            NodeClass::Unclassified => "n",
        }
    }

    pub const fn default_mesh_shape(&self) -> &'static str {
        match self {
            NodeClass::Evidence => "fact_ashlar",
            NodeClass::Claim => "note_prism",
            NodeClass::Question => "idea_capsule",
            NodeClass::Option => "option_frame",
            NodeClass::Decision => "decision_stave",
            NodeClass::Outcome => "outcome_plinth",
            NodeClass::Goal => "goal_beacon",
            NodeClass::Principle => "principle_keystone",
            NodeClass::Unclassified => "unclassified_wire",
        }
    }

    pub const fn default_elevation_offset(&self) -> f64 {
        match self {
            NodeClass::Evidence => 0.0,
            NodeClass::Unclassified => 0.4,
            NodeClass::Question => 0.6,
            NodeClass::Claim => 1.0,
            NodeClass::Option => 1.5,
            NodeClass::Decision => 2.2,
            NodeClass::Outcome => 2.8,
            NodeClass::Principle | NodeClass::Goal => 3.4,
        }
    }

    pub const fn visual_family(&self) -> &'static str {
        match self {
            NodeClass::Evidence | NodeClass::Outcome => "observe",
            NodeClass::Claim => "reason",
            NodeClass::Question => "inquire",
            NodeClass::Option | NodeClass::Decision => "act",
            NodeClass::Principle | NodeClass::Goal => "guide",
            NodeClass::Unclassified => "neutral",
        }
    }

    pub const fn default_label_zh(&self) -> &'static str {
        match self {
            NodeClass::Evidence => "证据",
            NodeClass::Claim => "推断",
            NodeClass::Question => "问题",
            NodeClass::Option => "备选",
            NodeClass::Decision => "决策",
            NodeClass::Outcome => "结果",
            NodeClass::Goal => "目标",
            NodeClass::Principle => "准则",
            NodeClass::Unclassified => "未分类",
        }
    }

    pub const fn default_label_en(&self) -> &'static str {
        match self {
            NodeClass::Evidence => "Evidence",
            NodeClass::Claim => "Claim",
            NodeClass::Question => "Question",
            NodeClass::Option => "Option",
            NodeClass::Decision => "Decision",
            NodeClass::Outcome => "Outcome",
            NodeClass::Goal => "Goal",
            NodeClass::Principle => "Principle",
            NodeClass::Unclassified => "Unclassified",
        }
    }
}

/// Author-declared epistemic maturity of a node (orthogonal to engine truth-maintenance `status`).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum NodeMaturity {
    Draft,
    #[default]
    Working,
    Settled,
}

impl NodeMaturity {
    pub const fn as_str(&self) -> &'static str {
        match self {
            NodeMaturity::Draft => "draft",
            NodeMaturity::Working => "working",
            NodeMaturity::Settled => "settled",
        }
    }

    pub fn parse_opt(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "draft" => Some(NodeMaturity::Draft),
            "working" => Some(NodeMaturity::Working),
            "settled" => Some(NodeMaturity::Settled),
            _ => None,
        }
    }
}

/// Bilingual `{ zh, en }` text that also deserializes from a plain string.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct LocalizedText {
    pub zh: String,
    pub en: String,
}

impl LocalizedText {
    pub fn new(zh: impl Into<String>, en: impl Into<String>) -> Self {
        Self {
            zh: zh.into(),
            en: en.into(),
        }
    }

    pub fn both(s: impl Into<String>) -> Self {
        let v = s.into();
        Self {
            zh: v.clone(),
            en: v,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.zh.trim().is_empty() && self.en.trim().is_empty()
    }

    pub fn for_lang(&self, lang: &str) -> &str {
        if lang.eq_ignore_ascii_case("en") {
            if !self.en.trim().is_empty() {
                &self.en
            } else {
                &self.zh
            }
        } else if !self.zh.trim().is_empty() {
            &self.zh
        } else {
            &self.en
        }
    }
}

impl<'de> Deserialize<'de> for LocalizedText {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct LocalizedVisitor;
        impl<'de> Visitor<'de> for LocalizedVisitor {
            type Value = LocalizedText;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a string or a { zh, en } map")
            }

            fn visit_str<E>(self, v: &str) -> std::result::Result<Self::Value, E>
            where
                E: de::Error,
            {
                Ok(LocalizedText::both(v))
            }

            fn visit_string<E>(self, v: String) -> std::result::Result<Self::Value, E>
            where
                E: de::Error,
            {
                Ok(LocalizedText::both(v))
            }

            fn visit_map<M>(self, mut map: M) -> std::result::Result<Self::Value, M::Error>
            where
                M: MapAccess<'de>,
            {
                let mut zh: Option<String> = None;
                let mut en: Option<String> = None;
                while let Some(key) = map.next_key::<String>()? {
                    match key.as_str() {
                        "zh" => zh = Some(map.next_value()?),
                        "en" => en = Some(map.next_value()?),
                        _ => {
                            let _: de::IgnoredAny = map.next_value()?;
                        }
                    }
                }
                let zh_val = zh.clone().or_else(|| en.clone()).unwrap_or_default();
                let en_val = en.or(zh).unwrap_or_default();
                Ok(LocalizedText {
                    zh: zh_val,
                    en: en_val,
                })
            }
        }

        deserializer.deserialize_any(LocalizedVisitor)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KindSpec {
    pub class: NodeClass,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<LocalizedText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maturity: Option<NodeMaturity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rank: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emphasis: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClassVisualOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rank: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedKind {
    pub kind: String,
    pub class: NodeClass,
    pub maturity_default: NodeMaturity,
    pub rank: u8,
    pub mesh_shape: String,
    pub elevation_offset: f64,
    pub label: LocalizedText,
}

fn default_schema_version() -> u32 {
    MODE_SCHEMA
}

fn default_entity_label() -> LocalizedText {
    LocalizedText::new("实体", "Entity")
}

fn default_authored_classes() -> Vec<NodeClass> {
    NodeClass::AUTHORED_CLASSES.to_vec()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RawKindSpec {
    class: String,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    label: Option<LocalizedText>,
    #[serde(default)]
    maturity: Option<NodeMaturity>,
    #[serde(default)]
    shape: Option<String>,
    #[serde(default)]
    rank: Option<u8>,
    #[serde(default)]
    emphasis: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RawModeFile {
    #[serde(default = "default_schema_version")]
    schema: u32,
    id: String,
    #[serde(default)]
    origin: Option<String>,
    #[serde(default)]
    extends: Option<String>,
    #[serde(default)]
    name: LocalizedText,
    #[serde(default)]
    description: LocalizedText,
    #[serde(default = "default_entity_label")]
    entity_label: LocalizedText,
    #[serde(default)]
    classes: Vec<String>,
    #[serde(default)]
    kinds: BTreeMap<String, RawKindSpec>,
    #[serde(default)]
    status_labels: BTreeMap<String, BTreeMap<String, LocalizedText>>,
    #[serde(default)]
    visual: BTreeMap<String, ClassVisualOverride>,
    #[serde(default)]
    structuring_guide: LocalizedText,
    #[serde(default)]
    lint: BTreeMap<String, String>,
    #[serde(flatten)]
    extra: BTreeMap<String, serde_yaml::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeSchema {
    #[serde(default = "default_schema_version")]
    pub schema: u32,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extends: Option<String>,
    pub name: LocalizedText,
    pub description: LocalizedText,
    #[serde(default = "default_entity_label")]
    pub entity_label: LocalizedText,
    #[serde(default = "default_authored_classes")]
    pub classes: Vec<NodeClass>,
    #[serde(default)]
    pub kinds: BTreeMap<String, KindSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub status_labels: BTreeMap<String, BTreeMap<String, LocalizedText>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub visual: BTreeMap<String, ClassVisualOverride>,
    #[serde(default)]
    pub structuring_guide: LocalizedText,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub lint: BTreeMap<String, String>,
    #[serde(default)]
    pub read_only_newer_schema: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<String>,
    #[serde(flatten, default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

/// Summary of one mode entry from built-in presets, `~/.keystave/modes/*.yml`, or `.keystave/modes/*.yml`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeLibraryEntry {
    pub id: String,
    /// `"builtin"` | `"user"` | `"project"`
    pub source: String,
    pub schema: u32,
    pub name: LocalizedText,
    pub description: LocalizedText,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extends: Option<String>,
    pub kind_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_yaml: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<String>,
}

/// Non-destructive validation result for a mode YAML draft (UI settings or assistant `keystave-mode` card).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeDraftValidation {
    pub valid: bool,
    pub id: String,
    pub schema: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<ModeSchema>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

fn unknown_mode_error(mode_id: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!(
        "unknown domain mode \"{mode_id}\"; use one of {} or add .keystave/modes/{mode_id}.yml",
        BUILTIN_MODE_IDS.join(", ")
    ))
}

pub fn is_valid_mode_id(mode_id: &str) -> bool {
    !mode_id.is_empty()
        && mode_id != "_core"
        && mode_id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

fn builtin_raw_yaml(mode_id: &str) -> Option<&'static str> {
    match mode_id {
        "_core" => Some(CORE_MODE_YML),
        "universal_core" => Some(UNIVERSAL_CORE_YML),
        "decision_os" => Some(DECISION_OS_YML),
        "venture_decision" => Some(VENTURE_DECISION_YML),
        "research_inquiry" => Some(RESEARCH_INQUIRY_YML),
        "knowledge_inquiry" => Some(KNOWLEDGE_INQUIRY_YML),
        "narrative_engine" => Some(NARRATIVE_ENGINE_YML),
        "adr_architect" => Some(ADR_ARCHITECT_YML),
        _ => None,
    }
}

impl ModeSchema {
    /// Parses the cross-scenario `_core.yml` base vocabulary.
    pub fn core() -> Self {
        Self::load_chain_with_home("_core", None, None, &mut Vec::new())
            .expect("_core.yml must be valid")
    }

    /// Resolves a built-in mode by ID (`BUILTIN_MODE_IDS`).
    pub fn builtin(mode_id: &str) -> Result<Self> {
        if !BUILTIN_MODE_IDS.contains(&mode_id) {
            return Err(unknown_mode_error(mode_id));
        }
        Self::load_chain_with_home(mode_id, None, None, &mut Vec::new())
    }

    /// All 7 built-in modes in canonical `BUILTIN_MODE_IDS` order.
    pub fn builtin_catalog() -> Vec<Self> {
        BUILTIN_MODE_IDS
            .iter()
            .map(|id| Self::builtin(id).expect("built-in mode must resolve"))
            .collect()
    }

    /// Renders a self-contained flattened mode YAML snapshot (`extends` omitted, `origin` stamped)
    /// suitable for persisting to `<project_dir>/.keystave/modes/<id>.yml`.
    pub fn builtin_snapshot_yaml(mode_id: &str) -> Result<String> {
        let raw = builtin_raw_yaml(mode_id).ok_or_else(|| unknown_mode_error(mode_id))?;
        let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
        let mut resolved = Self::builtin(mode_id)?;
        resolved.extends = None;
        resolved.origin = Some(format!("builtin:{mode_id}@{hash}"));
        resolved.diagnostics.clear();
        Ok(serde_yaml::to_string(&resolved)?)
    }

    /// Renders `self` as a self-contained flattened snapshot YAML with an explicit `origin`.
    pub fn to_flattened_snapshot_yaml(&self, origin: Option<String>) -> Result<String> {
        let mut copy = self.clone();
        copy.extends = None;
        copy.origin = origin;
        copy.diagnostics.clear();
        Ok(serde_yaml::to_string(&copy)?)
    }

    /// Validates and resolves an arbitrary YAML draft string against optional `vault_root` parents.
    pub fn parse_and_resolve_yaml(raw: &str, vault_root: Option<&Path>) -> Result<Self> {
        let home = crate::projects::resolve_keystave_home_dir();
        Self::parse_and_resolve_yaml_with_home(raw, vault_root, home.as_deref())
    }

    pub fn parse_and_resolve_yaml_with_home(
        raw: &str,
        vault_root: Option<&Path>,
        home_dir: Option<&Path>,
    ) -> Result<Self> {
        let parsed: RawModeFile = serde_yaml::from_str(raw)?;
        if !is_valid_mode_id(&parsed.id) && parsed.id != "_core" {
            return Err(KeystaveError::InvalidInput(format!(
                "invalid mode id \"{}\"; expected [a-z0-9_-]",
                parsed.id
            )));
        }
        let mut visited = vec![parsed.id.clone()];
        Self::resolve_raw_file_with_home(parsed, vault_root, home_dir, &mut visited)
    }

    /// Whether `mode_id` is known in `vault_root` (built-in, project `.keystave/modes/<id>.yml`, or
    /// user mode library `~/.keystave/modes/<id>.yml`).
    pub fn is_known(vault_root: &Path, mode_id: &str) -> bool {
        let home = crate::projects::resolve_keystave_home_dir();
        Self::is_known_with_home(vault_root, home.as_deref(), mode_id)
    }

    pub fn is_known_with_home(vault_root: &Path, home_dir: Option<&Path>, mode_id: &str) -> bool {
        if !is_valid_mode_id(mode_id) {
            return false;
        }
        if BUILTIN_MODE_IDS.contains(&mode_id) {
            return true;
        }
        if vault_root
            .join(".keystave")
            .join("modes")
            .join(format!("{mode_id}.yml"))
            .is_file()
        {
            return true;
        }
        if let Some(home) = home_dir {
            if home.join("modes").join(format!("{mode_id}.yml")).is_file() {
                return true;
            }
        }
        false
    }

    pub fn require_known(vault_root: &Path, mode_id: &str) -> Result<()> {
        let home = crate::projects::resolve_keystave_home_dir();
        Self::require_known_with_home(vault_root, home.as_deref(), mode_id)
    }

    pub fn require_known_with_home(
        vault_root: &Path,
        home_dir: Option<&Path>,
        mode_id: &str,
    ) -> Result<()> {
        if Self::is_known_with_home(vault_root, home_dir, mode_id) {
            return Ok(());
        }
        Err(unknown_mode_error(mode_id))
    }

    pub fn require_builtin(mode_id: &str) -> Result<()> {
        let home = crate::projects::resolve_keystave_home_dir();
        Self::require_builtin_or_home(mode_id, home.as_deref())
    }

    pub fn require_builtin_or_home(mode_id: &str, home_dir: Option<&Path>) -> Result<()> {
        if BUILTIN_MODE_IDS.contains(&mode_id) {
            return Ok(());
        }
        if is_valid_mode_id(mode_id) {
            if let Some(home) = home_dir {
                if home.join("modes").join(format!("{mode_id}.yml")).is_file() {
                    return Ok(());
                }
            }
        }
        Err(unknown_mode_error(mode_id))
    }

    /// Loads `<vault_root>/.keystave/modes/<mode_id>.yml` when present, else falls back to
    /// `<home_dir>/modes/<mode_id>.yml`, else built-in. Broken custom YAML files emit a diagnostic
    /// and fall back cleanly without failing vault load.
    pub fn load_from_vault(vault_root: &Path, mode_id: &str) -> Result<Self> {
        let home = crate::projects::resolve_keystave_home_dir();
        Self::load_from_vault_with_home(vault_root, mode_id, home.as_deref())
    }

    pub fn load_from_vault_with_home(
        vault_root: &Path,
        mode_id: &str,
        home_dir: Option<&Path>,
    ) -> Result<Self> {
        let mode_path = vault_root
            .join(".keystave")
            .join("modes")
            .join(format!("{mode_id}.yml"));
        if mode_path.is_file() {
            match fs::read_to_string(&mode_path)
                .map_err(KeystaveError::from)
                .and_then(|raw| {
                    Self::parse_and_resolve_yaml_with_home(&raw, Some(vault_root), home_dir)
                }) {
                Ok(schema) => return Ok(schema),
                Err(err) => {
                    let mut fallback =
                        Self::builtin(mode_id).or_else(|_| Self::builtin("universal_core"))?;
                    fallback.diagnostics.push(format!(
                        "modes/{mode_id}.yml failed to load ({err}); using fallback"
                    ));
                    return Ok(fallback);
                }
            }
        }
        if let Some(home) = home_dir {
            let lib_path = home.join("modes").join(format!("{mode_id}.yml"));
            if lib_path.is_file() {
                match fs::read_to_string(&lib_path)
                    .map_err(KeystaveError::from)
                    .and_then(|raw| {
                        Self::parse_and_resolve_yaml_with_home(&raw, Some(vault_root), Some(home))
                    }) {
                    Ok(schema) => return Ok(schema),
                    Err(err) => {
                        let mut fallback = Self::builtin("universal_core")?;
                        fallback.diagnostics.push(format!(
                            "user mode library \"{mode_id}.yml\" failed to load ({err}); using fallback"
                        ));
                        return Ok(fallback);
                    }
                }
            }
        }
        Self::builtin(mode_id).or_else(|_| {
            let mut fallback = Self::builtin("universal_core")?;
            fallback.diagnostics.push(format!(
                "unknown project mode \"{mode_id}\"; using universal_core"
            ));
            Ok(fallback)
        })
    }

    /// Validates an arbitrary mode YAML draft without touching disk.
    pub fn validate_draft(raw_yaml: &str, vault_root: Option<&Path>) -> ModeDraftValidation {
        let home = crate::projects::resolve_keystave_home_dir();
        Self::validate_draft_in_home(raw_yaml, vault_root, home.as_deref())
    }

    pub fn validate_draft_in_home(
        raw_yaml: &str,
        vault_root: Option<&Path>,
        home_dir: Option<&Path>,
    ) -> ModeDraftValidation {
        let parsed: RawModeFile = match serde_yaml::from_str(raw_yaml) {
            Ok(p) => p,
            Err(err) => {
                return ModeDraftValidation {
                    valid: false,
                    id: String::new(),
                    schema: MODE_SCHEMA,
                    resolved: None,
                    errors: vec![format!("YAML parse error: {err}")],
                    warnings: vec![],
                };
            }
        };
        let draft_id = parsed.id.trim().to_string();
        let draft_schema = parsed.schema;
        let mut errors = Vec::new();
        let mut warnings = Vec::new();

        if !is_valid_mode_id(&draft_id) {
            errors.push(format!(
                "invalid mode id \"{draft_id}\"; expected non-empty [a-z0-9_-] and not _core"
            ));
        }
        if draft_schema > MODE_SCHEMA {
            errors.push(format!(
                "mode \"{draft_id}\" declares schema {draft_schema}, but this Keystave build supports <= {MODE_SCHEMA}"
            ));
        }
        if BUILTIN_MODE_IDS.contains(&draft_id.as_str()) {
            warnings.push(format!(
                "\"{draft_id}\" is a built-in mode id; choose a custom id when saving to ~/.keystave/modes/"
            ));
        }

        if !errors.is_empty() {
            return ModeDraftValidation {
                valid: false,
                id: draft_id,
                schema: draft_schema,
                resolved: None,
                errors,
                warnings,
            };
        }

        let mut visited = vec![draft_id.clone()];
        match Self::resolve_raw_file_with_home(parsed, vault_root, home_dir, &mut visited) {
            Ok(resolved) => {
                if resolved.kinds.is_empty() {
                    warnings.push("mode defines no custom kinds yet".to_string());
                }
                let missing_classes: Vec<&str> = resolved
                    .classes
                    .iter()
                    .filter(|cls| !resolved.kinds.values().any(|k| k.class == **cls))
                    .map(|cls| cls.as_str())
                    .collect();
                if !missing_classes.is_empty() {
                    warnings.push(format!(
                        "classes without explicit kinds: {}",
                        missing_classes.join(", ")
                    ));
                }
                warnings.extend(resolved.diagnostics.iter().cloned());
                ModeDraftValidation {
                    valid: true,
                    id: resolved.id.clone(),
                    schema: resolved.schema,
                    resolved: Some(resolved),
                    errors,
                    warnings,
                }
            }
            Err(err) => {
                errors.push(err.to_string());
                ModeDraftValidation {
                    valid: false,
                    id: draft_id,
                    schema: draft_schema,
                    resolved: None,
                    errors,
                    warnings,
                }
            }
        }
    }

    /// Lists built-in modes, user library modes (`<home_dir>/modes/*.yml`), and project-only modes.
    pub fn list_library_in_home(
        home_dir: Option<&Path>,
        vault_root: Option<&Path>,
    ) -> Vec<ModeLibraryEntry> {
        let mut entries = Vec::new();
        let mut seen_ids = BTreeSet::new();

        for id in BUILTIN_MODE_IDS {
            if let Ok(resolved) = Self::builtin(id) {
                entries.push(ModeLibraryEntry {
                    id: id.to_string(),
                    source: "builtin".to_string(),
                    schema: resolved.schema,
                    name: resolved.name,
                    description: resolved.description,
                    extends: resolved.extends,
                    kind_count: resolved.kinds.len(),
                    raw_yaml: builtin_raw_yaml(id).map(str::to_string),
                    diagnostics: resolved.diagnostics,
                });
                seen_ids.insert(id.to_string());
            }
        }

        if let Some(home) = home_dir {
            let dir = home.join("modes");
            if let Ok(read_dir) = fs::read_dir(&dir) {
                let mut paths: Vec<_> = read_dir
                    .filter_map(|e| e.ok().map(|d| d.path()))
                    .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("yml"))
                    .collect();
                paths.sort();
                for path in paths {
                    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if stem.starts_with('.') || stem == "_core" || BUILTIN_MODE_IDS.contains(&stem)
                    {
                        continue;
                    }
                    let Ok(raw) = fs::read_to_string(&path) else {
                        continue;
                    };
                    match Self::parse_and_resolve_yaml_with_home(&raw, vault_root, Some(home)) {
                        Ok(resolved) => {
                            seen_ids.insert(resolved.id.clone());
                            entries.push(ModeLibraryEntry {
                                id: resolved.id,
                                source: "user".to_string(),
                                schema: resolved.schema,
                                name: resolved.name,
                                description: resolved.description,
                                extends: resolved.extends,
                                kind_count: resolved.kinds.len(),
                                raw_yaml: Some(raw),
                                diagnostics: resolved.diagnostics,
                            });
                        }
                        Err(err) => {
                            seen_ids.insert(stem.to_string());
                            entries.push(ModeLibraryEntry {
                                id: stem.to_string(),
                                source: "user".to_string(),
                                schema: MODE_SCHEMA,
                                name: LocalizedText::both(stem),
                                description: LocalizedText::default(),
                                extends: None,
                                kind_count: 0,
                                raw_yaml: Some(raw),
                                diagnostics: vec![err.to_string()],
                            });
                        }
                    }
                }
            }
        }

        if let Some(root) = vault_root {
            let dir = root.join(".keystave").join("modes");
            if let Ok(read_dir) = fs::read_dir(&dir) {
                let mut paths: Vec<_> = read_dir
                    .filter_map(|e| e.ok().map(|d| d.path()))
                    .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("yml"))
                    .collect();
                paths.sort();
                for path in paths {
                    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if stem.starts_with('.') || stem == "_core" || seen_ids.contains(stem) {
                        continue;
                    }
                    let Ok(raw) = fs::read_to_string(&path) else {
                        continue;
                    };
                    if let Ok(resolved) =
                        Self::parse_and_resolve_yaml_with_home(&raw, Some(root), home_dir)
                    {
                        seen_ids.insert(resolved.id.clone());
                        entries.push(ModeLibraryEntry {
                            id: resolved.id,
                            source: "project".to_string(),
                            schema: resolved.schema,
                            name: resolved.name,
                            description: resolved.description,
                            extends: resolved.extends,
                            kind_count: resolved.kinds.len(),
                            raw_yaml: Some(raw),
                            diagnostics: resolved.diagnostics,
                        });
                    }
                }
            }
        }

        entries
    }

    pub fn list_user_library_modes_in_home(home_dir: &Path) -> Result<Vec<ModeLibraryEntry>> {
        Ok(Self::list_library_in_home(Some(home_dir), None)
            .into_iter()
            .filter(|e| e.source == "user")
            .collect())
    }

    pub fn list_user_library_modes() -> Result<Vec<ModeLibraryEntry>> {
        let Some(home) = crate::projects::resolve_keystave_home_dir() else {
            return Ok(Vec::new());
        };
        Self::list_user_library_modes_in_home(&home)
    }

    /// Saves a validated custom mode YAML into `<home_dir>/modes/<id>.yml`, refusing `_core`
    /// and any ID in `BUILTIN_MODE_IDS`.
    pub fn save_user_library_mode_in_home(
        home_dir: &Path,
        raw_yaml: &str,
    ) -> Result<ModeLibraryEntry> {
        let validation = Self::validate_draft_in_home(raw_yaml, None, Some(home_dir));
        if !validation.valid {
            return Err(KeystaveError::InvalidInput(validation.errors.join("; ")));
        }
        let resolved = validation.resolved.ok_or_else(|| {
            KeystaveError::InvalidInput("mode draft failed to resolve".to_string())
        })?;
        if resolved.id == "_core" || BUILTIN_MODE_IDS.contains(&resolved.id.as_str()) {
            return Err(KeystaveError::InvalidInput(format!(
                "cannot overwrite built-in mode \"{}\"; use a custom mode id",
                resolved.id
            )));
        }
        let modes_dir = home_dir.join("modes");
        fs::create_dir_all(&modes_dir)?;
        let target = modes_dir.join(format!("{}.yml", resolved.id));
        let normalized = raw_yaml.trim_end().to_string() + "\n";
        write_atomic_mode_file(&target, &normalized)?;
        Ok(ModeLibraryEntry {
            id: resolved.id,
            source: "user".to_string(),
            schema: resolved.schema,
            name: resolved.name,
            description: resolved.description,
            extends: resolved.extends,
            kind_count: resolved.kinds.len(),
            raw_yaml: Some(normalized),
            diagnostics: resolved.diagnostics,
        })
    }

    pub fn save_user_library_mode(raw_yaml: &str) -> Result<ModeLibraryEntry> {
        let home = crate::projects::resolve_keystave_home_dir().ok_or_else(|| {
            KeystaveError::InvalidInput("unable to resolve ~/.keystave home directory".to_string())
        })?;
        Self::save_user_library_mode_in_home(&home, raw_yaml)
    }

    /// Deletes `<home_dir>/modes/<mode_id>.yml`, refusing built-in IDs and modes extended by others.
    pub fn delete_user_library_mode_in_home(home_dir: &Path, mode_id: &str) -> Result<()> {
        let clean_id = mode_id.trim();
        if clean_id == "_core" || BUILTIN_MODE_IDS.contains(&clean_id) {
            return Err(KeystaveError::InvalidInput(format!(
                "cannot delete built-in mode \"{clean_id}\""
            )));
        }
        if !is_valid_mode_id(clean_id) {
            return Err(KeystaveError::InvalidInput(format!(
                "invalid mode id \"{clean_id}\""
            )));
        }
        let modes_dir = home_dir.join("modes");
        let target = modes_dir.join(format!("{clean_id}.yml"));
        if !target.is_file() {
            return Err(KeystaveError::InvalidInput(format!(
                "user mode \"{clean_id}\" not found in ~/.keystave/modes/"
            )));
        }
        if let Ok(read_dir) = fs::read_dir(&modes_dir) {
            for entry in read_dir.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("yml") {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if stem == clean_id {
                    continue;
                }
                if let Ok(raw) = fs::read_to_string(&path) {
                    if let Ok(parsed) = serde_yaml::from_str::<RawModeFile>(&raw) {
                        if parsed.extends.as_deref() == Some(clean_id) {
                            return Err(KeystaveError::InvalidInput(format!(
                                "cannot delete mode \"{clean_id}\" while \"{}\" extends it",
                                parsed.id
                            )));
                        }
                    }
                }
            }
        }
        fs::remove_file(&target)?;
        Ok(())
    }

    pub fn delete_user_library_mode(mode_id: &str) -> Result<()> {
        let home = crate::projects::resolve_keystave_home_dir().ok_or_else(|| {
            KeystaveError::InvalidInput("unable to resolve ~/.keystave home directory".to_string())
        })?;
        Self::delete_user_library_mode_in_home(&home, mode_id)
    }

    /// Resolves a `kind` tag deterministically:
    /// 1. Active mode's merged `kinds` keys and `aliases`
    /// 2. `_core.yml` base kinds and aliases
    /// 3. The 8 canonical `NodeClass` names
    /// 4. Otherwise `NodeClass::Unclassified` (never substring-guessed).
    pub fn resolve_kind(&self, raw_kind: &str) -> ResolvedKind {
        let norm = normalize_kind_key(raw_kind);
        if norm.is_empty() {
            return self.unclassified_resolution(raw_kind);
        }

        if let Some((canon_key, spec)) = self.find_in_kinds(&norm) {
            return self.build_resolved_kind(&norm, canon_key, spec);
        }

        let core = Self::core();
        if let Some((canon_key, spec)) = core.find_in_kinds(&norm) {
            return self.build_resolved_kind(&norm, canon_key, spec);
        }

        if let Some(cls) = NodeClass::parse_authored(&norm) {
            return self.build_class_resolution(&norm, cls);
        }

        self.unclassified_resolution(&norm)
    }

    /// Picks a canonical `kind` tag in this mode for a given `NodeClass` (used by starter templates
    /// and deterministic offline structuring).
    pub fn preferred_kind_for_class(&self, target: NodeClass, prefer_ascii: bool) -> String {
        for (key, spec) in &self.kinds {
            if spec.class == target {
                if prefer_ascii {
                    if key.is_ascii() {
                        return normalize_kind_key(key);
                    }
                    if let Some(ascii_alias) = spec.aliases.iter().find(|a| a.is_ascii()) {
                        return normalize_kind_key(ascii_alias);
                    }
                } else {
                    return normalize_kind_key(key);
                }
            }
        }
        target.as_str().to_string()
    }

    fn find_in_kinds<'a>(&'a self, norm_query: &str) -> Option<(&'a str, &'a KindSpec)> {
        for (key, spec) in &self.kinds {
            if normalize_kind_key(key) == norm_query {
                return Some((key.as_str(), spec));
            }
            if spec
                .aliases
                .iter()
                .any(|alias| normalize_kind_key(alias) == norm_query)
            {
                return Some((key.as_str(), spec));
            }
        }
        None
    }

    fn build_resolved_kind(
        &self,
        queried_kind: &str,
        canon_key: &str,
        spec: &KindSpec,
    ) -> ResolvedKind {
        let class_override = self.visual.get(spec.class.as_str());
        let rank = spec
            .rank
            .or_else(|| class_override.and_then(|o| o.rank))
            .unwrap_or_else(|| spec.class.default_rank())
            .clamp(1, 6);
        let mesh_shape = spec
            .shape
            .clone()
            .or_else(|| class_override.and_then(|o| o.shape.clone()))
            .unwrap_or_else(|| spec.class.default_mesh_shape().to_string());
        let elevation_offset = elevation_for_rank_and_class(rank, spec.class);
        let label = spec
            .label
            .clone()
            .unwrap_or_else(|| LocalizedText::new(canon_key, spec.class.default_label_en()));
        ResolvedKind {
            kind: queried_kind.to_string(),
            class: spec.class,
            maturity_default: spec.maturity.unwrap_or(NodeMaturity::Working),
            rank,
            mesh_shape,
            elevation_offset,
            label,
        }
    }

    fn build_class_resolution(&self, queried_kind: &str, cls: NodeClass) -> ResolvedKind {
        let class_override = self.visual.get(cls.as_str());
        let rank = class_override
            .and_then(|o| o.rank)
            .unwrap_or_else(|| cls.default_rank())
            .clamp(1, 6);
        let mesh_shape = class_override
            .and_then(|o| o.shape.clone())
            .unwrap_or_else(|| cls.default_mesh_shape().to_string());
        ResolvedKind {
            kind: queried_kind.to_string(),
            class: cls,
            maturity_default: NodeMaturity::Working,
            rank,
            mesh_shape,
            elevation_offset: elevation_for_rank_and_class(rank, cls),
            label: LocalizedText::new(cls.default_label_zh(), cls.default_label_en()),
        }
    }

    fn unclassified_resolution(&self, raw_kind: &str) -> ResolvedKind {
        let clean = normalize_kind_key(raw_kind);
        let display = if clean.is_empty() {
            raw_kind.trim().to_string()
        } else {
            clean.clone()
        };
        ResolvedKind {
            kind: clean,
            class: NodeClass::Unclassified,
            maturity_default: NodeMaturity::Working,
            rank: NodeClass::Unclassified.default_rank(),
            mesh_shape: NodeClass::Unclassified.default_mesh_shape().to_string(),
            elevation_offset: NodeClass::Unclassified.default_elevation_offset(),
            label: LocalizedText::both(display),
        }
    }

    fn load_chain_with_home(
        mode_id: &str,
        vault_root: Option<&Path>,
        home_dir: Option<&Path>,
        visited: &mut Vec<String>,
    ) -> Result<Self> {
        if visited.len() > MAX_EXTENDS_DEPTH + 1 {
            return Err(KeystaveError::InvalidInput(format!(
                "mode extends chain exceeds max depth {MAX_EXTENDS_DEPTH}: {}",
                visited.join(" -> ")
            )));
        }
        if visited.iter().any(|v| v == mode_id) {
            return Err(KeystaveError::InvalidInput(format!(
                "cycle in mode extends chain: {} -> {mode_id}",
                visited.join(" -> ")
            )));
        }
        visited.push(mode_id.to_string());

        if let Some(root) = vault_root {
            let vault_file = root
                .join(".keystave")
                .join("modes")
                .join(format!("{mode_id}.yml"));
            if vault_file.is_file() {
                let raw = fs::read_to_string(&vault_file)?;
                let parsed: RawModeFile = serde_yaml::from_str(&raw)?;
                return Self::resolve_raw_file_with_home(parsed, vault_root, home_dir, visited);
            }
        }

        if let Some(home) = home_dir {
            let lib_file = home.join("modes").join(format!("{mode_id}.yml"));
            if lib_file.is_file() {
                let raw = fs::read_to_string(&lib_file)?;
                let parsed: RawModeFile = serde_yaml::from_str(&raw)?;
                return Self::resolve_raw_file_with_home(parsed, vault_root, Some(home), visited);
            }
        }

        let raw = builtin_raw_yaml(mode_id).ok_or_else(|| unknown_mode_error(mode_id))?;
        let parsed: RawModeFile = serde_yaml::from_str(raw)?;
        Self::resolve_raw_file_with_home(parsed, vault_root, home_dir, visited)
    }

    fn resolve_raw_file_with_home(
        raw: RawModeFile,
        vault_root: Option<&Path>,
        home_dir: Option<&Path>,
        visited: &mut Vec<String>,
    ) -> Result<Self> {
        let mut diagnostics = Vec::new();
        let read_only_newer_schema = raw.schema > MODE_SCHEMA;
        if read_only_newer_schema {
            diagnostics.push(format!(
                "mode \"{}\" uses newer schema {} (supported: {}); opened read-only",
                raw.id, raw.schema, MODE_SCHEMA
            ));
        }

        // Validate intra-file duplicate keys & aliases
        let mut seen_tokens: BTreeSet<String> = BTreeSet::new();
        let mut parsed_kinds: BTreeMap<String, KindSpec> = BTreeMap::new();
        for (raw_key, raw_spec) in raw.kinds {
            let norm_key = normalize_kind_key(&raw_key);
            if norm_key.is_empty() {
                return Err(KeystaveError::InvalidInput(format!(
                    "mode \"{}\" contains an empty kind key",
                    raw.id
                )));
            }
            if !seen_tokens.insert(norm_key.clone()) {
                return Err(KeystaveError::InvalidInput(format!(
                    "mode \"{}\" defines duplicate kind or alias \"{raw_key}\"",
                    raw.id
                )));
            }
            let cls = match NodeClass::parse_authored(&raw_spec.class) {
                Some(c) => c,
                None if read_only_newer_schema => {
                    diagnostics.push(format!(
                        "kind \"{raw_key}\" uses unknown future class \"{}\"; treated as unclassified",
                        raw_spec.class
                    ));
                    NodeClass::Unclassified
                }
                None => {
                    return Err(KeystaveError::InvalidInput(format!(
                        "mode \"{}\" kind \"{raw_key}\" references unknown class \"{}\"",
                        raw.id, raw_spec.class
                    )));
                }
            };

            let mut clean_aliases = Vec::new();
            for alias in raw_spec.aliases {
                let norm_alias = normalize_kind_key(&alias);
                if norm_alias.is_empty() || norm_alias == norm_key {
                    continue;
                }
                if !seen_tokens.insert(norm_alias) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "mode \"{}\" defines duplicate kind or alias \"{alias}\"",
                        raw.id
                    )));
                }
                clean_aliases.push(alias);
            }

            parsed_kinds.insert(
                raw_key,
                KindSpec {
                    class: cls,
                    aliases: clean_aliases,
                    label: raw_spec.label,
                    maturity: raw_spec.maturity,
                    shape: raw_spec.shape,
                    rank: raw_spec.rank,
                    emphasis: raw_spec.emphasis,
                },
            );
        }

        // Determine parent schema if `extends` is set (or implicit `_core` when omitted on non-core modes without `origin`)
        let parent_opt = if raw.id == "_core" {
            None
        } else if let Some(ref ext) = raw.extends {
            Some(Self::load_chain_with_home(
                ext, vault_root, home_dir, visited,
            )?)
        } else if raw.origin.is_none() {
            Some(Self::load_chain_with_home(
                "_core", vault_root, home_dir, visited,
            )?)
        } else {
            None
        };

        let mut merged_kinds = BTreeMap::new();
        let mut merged_status_labels = BTreeMap::new();
        let mut merged_visual = BTreeMap::new();
        let mut merged_lint = BTreeMap::new();

        if let Some(ref parent) = parent_opt {
            diagnostics.extend(parent.diagnostics.iter().cloned());
            // Copy parent kinds, pruning keys or aliases shadowed by child's `seen_tokens`
            for (pkey, pspec) in &parent.kinds {
                if seen_tokens.contains(&normalize_kind_key(pkey)) {
                    continue;
                }
                let mut filtered_spec = pspec.clone();
                filtered_spec
                    .aliases
                    .retain(|a| !seen_tokens.contains(&normalize_kind_key(a)));
                merged_kinds.insert(pkey.clone(), filtered_spec);
            }
            merged_status_labels = parent.status_labels.clone();
            merged_visual = parent.visual.clone();
            merged_lint = parent.lint.clone();
        }

        for (k, v) in parsed_kinds {
            merged_kinds.insert(k, v);
        }
        for (cls_key, map) in raw.status_labels {
            let entry = merged_status_labels.entry(cls_key).or_default();
            for (st_key, text) in map {
                entry.insert(st_key, text);
            }
        }
        for (vk, vv) in raw.visual {
            merged_visual.insert(vk, vv);
        }
        for (lk, lv) in raw.lint {
            merged_lint.insert(lk, lv);
        }

        let classes = if raw.classes.is_empty() {
            parent_opt
                .as_ref()
                .map(|p| p.classes.clone())
                .unwrap_or_else(default_authored_classes)
        } else {
            let mut cls_vec = Vec::new();
            for c_str in &raw.classes {
                if let Some(c) = NodeClass::parse_authored(c_str) {
                    if !cls_vec.contains(&c) {
                        cls_vec.push(c);
                    }
                } else if !read_only_newer_schema {
                    return Err(KeystaveError::InvalidInput(format!(
                        "mode \"{}\" lists unknown class \"{c_str}\"",
                        raw.id
                    )));
                }
            }
            if cls_vec.is_empty() {
                default_authored_classes()
            } else {
                cls_vec
            }
        };

        let name = if raw.name.is_empty() {
            parent_opt
                .as_ref()
                .map(|p| p.name.clone())
                .unwrap_or_else(|| LocalizedText::both(&raw.id))
        } else {
            raw.name
        };
        let description = if raw.description.is_empty() {
            parent_opt
                .as_ref()
                .map(|p| p.description.clone())
                .unwrap_or_default()
        } else {
            raw.description
        };
        let entity_label = if raw.entity_label.is_empty() {
            parent_opt
                .as_ref()
                .map(|p| p.entity_label.clone())
                .unwrap_or_else(default_entity_label)
        } else {
            raw.entity_label
        };

        let mut structuring_guide = if !raw.structuring_guide.is_empty() {
            raw.structuring_guide
        } else if let Some(ref parent) = parent_opt {
            parent.structuring_guide.clone()
        } else {
            LocalizedText::default()
        };

        if structuring_guide.is_empty() && raw.id != "_core" {
            structuring_guide = synthesize_structuring_guide(&classes, &merged_kinds);
        }

        Ok(Self {
            schema: raw.schema,
            id: raw.id,
            origin: raw.origin,
            extends: raw.extends,
            name,
            description,
            entity_label,
            classes,
            kinds: merged_kinds,
            status_labels: merged_status_labels,
            visual: merged_visual,
            structuring_guide,
            lint: merged_lint,
            read_only_newer_schema,
            diagnostics,
            extra: raw.extra,
        })
    }
}

fn write_atomic_mode_file(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_extension(format!("yml.tmp.{}.{stamp}", std::process::id()));
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn elevation_for_rank_and_class(rank: u8, cls: NodeClass) -> f64 {
    if rank == cls.default_rank() {
        return cls.default_elevation_offset();
    }
    match rank {
        0 | 1 => 0.0,
        2 => 1.0,
        3 => 1.5,
        4 => 2.2,
        5 => 2.8,
        _ => 3.4,
    }
}

fn synthesize_structuring_guide(
    classes: &[NodeClass],
    kinds: &BTreeMap<String, KindSpec>,
) -> LocalizedText {
    let mut zh_lines = vec!["按项目语义类与场景词汇整理节点：".to_string()];
    let mut en_lines =
        vec!["Classify nodes using the project's semantic classes and kinds:".to_string()];
    for &cls in classes {
        let mut matching: Vec<String> = kinds
            .iter()
            .filter(|(_, spec)| spec.class == cls)
            .map(|(k, _)| format!("[{k}]"))
            .collect();
        if matching.is_empty() {
            matching.push(format!("[{}]", cls.as_str()));
        }
        let joined = matching.join(" / ");
        zh_lines.push(format!(
            "- {} ({}): {}",
            joined,
            cls.as_str(),
            cls.default_label_zh()
        ));
        en_lines.push(format!(
            "- {} ({}): {}",
            joined,
            cls.as_str(),
            cls.default_label_en()
        ));
    }
    LocalizedText::new(zh_lines.join("\n"), en_lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_builtins_resolve_cleanly_and_cover_eight_classes() {
        for id in BUILTIN_MODE_IDS {
            let schema = ModeSchema::builtin(id).unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(schema.id, id);
            assert!(
                schema.diagnostics.is_empty(),
                "{id}: {:?}",
                schema.diagnostics
            );
            assert_eq!(schema.classes.len(), 8, "{id}");
            assert!(!schema.structuring_guide.is_empty(), "{id}");
        }
    }

    #[test]
    fn resolve_kind_never_substring_guesses_and_isolates_modes() {
        let adr = ModeSchema::builtin("adr_architect").unwrap();
        assert_eq!(adr.resolve_kind("现象").class, NodeClass::Evidence);
        assert_eq!(adr.resolve_kind("排查").class, NodeClass::Question);
        assert_eq!(
            adr.resolve_kind("排查").maturity_default,
            NodeMaturity::Draft
        );
        assert_eq!(adr.resolve_kind("权宜").class, NodeClass::Option);
        assert_eq!(adr.resolve_kind("决议").class, NodeClass::Decision);
        assert_eq!(adr.resolve_kind("修复").class, NodeClass::Outcome);
        assert_eq!(adr.resolve_kind("SLO").class, NodeClass::Goal);
        assert_eq!(adr.resolve_kind("红线").class, NodeClass::Principle);

        // Former P4 regressions (`经` substring -> L5, cross-mode leakage) now stay Unclassified:
        assert_eq!(adr.resolve_kind("经济").class, NodeClass::Unclassified);
        assert_eq!(adr.resolve_kind("神经").class, NodeClass::Unclassified);
        assert_eq!(adr.resolve_kind("名场面").class, NodeClass::Unclassified);

        // Class names always resolve in every mode:
        for cls in NodeClass::AUTHORED_CLASSES {
            assert_eq!(adr.resolve_kind(cls.as_str()).class, cls);
        }

        // Custom mode without `extends` still resolves `_core` before bare `NodeClass` names,
        // preserving `_core` defaults such as `question` / `option` -> `maturity_default: Draft`.
        let standalone = ModeSchema::parse_and_resolve_yaml(
            "schema: 1\nid: custom_isolated\norigin: \"custom:custom_isolated@test\"\nkinds:\n  signal: { class: evidence }\n",
            None,
        )
        .unwrap();
        assert_eq!(standalone.resolve_kind("signal").class, NodeClass::Evidence);
        assert_eq!(
            standalone.resolve_kind("question").class,
            NodeClass::Question
        );
        assert_eq!(
            standalone.resolve_kind("question").maturity_default,
            NodeMaturity::Draft
        );
        assert_eq!(
            standalone.resolve_kind("option").maturity_default,
            NodeMaturity::Draft
        );
    }

    #[test]
    fn flattened_snapshot_is_self_contained_and_preserves_unknown_keys() {
        let snap = ModeSchema::builtin_snapshot_yaml("venture_decision").unwrap();
        let reloaded = ModeSchema::parse_and_resolve_yaml(&snap, None).unwrap();
        assert!(reloaded.extends.is_none());
        assert!(reloaded
            .origin
            .as_deref()
            .is_some_and(|o| o.starts_with("builtin:venture_decision@")));
        assert_eq!(reloaded.resolve_kind("拍板").class, NodeClass::Decision);
        assert_eq!(reloaded.resolve_kind("护城河").class, NodeClass::Principle);

        let with_extra = format!("{snap}\ncustom_future_field: 42\n");
        let parsed_extra = ModeSchema::parse_and_resolve_yaml(&with_extra, None).unwrap();
        assert!(parsed_extra.extra.contains_key("custom_future_field"));
    }

    #[test]
    fn rejects_duplicate_keys_and_extends_cycles_and_tolerates_newer_schema() {
        let dup = r#"
schema: 1
id: custom_dup
kinds:
  foo: { class: evidence, aliases: [bar] }
  bar: { class: claim }
"#;
        assert!(ModeSchema::parse_and_resolve_yaml(dup, None).is_err());

        let future = r#"
schema: 2
id: future_mode
kinds:
  quantum_node: { class: super_future_class }
"#;
        let resolved = ModeSchema::parse_and_resolve_yaml(future, None).unwrap();
        assert!(resolved.read_only_newer_schema);
        assert_eq!(
            resolved.resolve_kind("quantum_node").class,
            NodeClass::Unclassified
        );
    }

    #[test]
    fn generated_hud_builtin_modes_matches_catalog() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/desktop/src/workbench/project/builtinModes.generated.ts");
        let catalog: Vec<ModeSchema> = ModeSchema::builtin_catalog()
            .into_iter()
            .map(|mut m| {
                m.extends = None;
                m
            })
            .collect();
        let json = serde_json::to_string_pretty(&catalog).expect("json");
        let expected = format!(
            "// Generated from crates/keystave-core/assets/modes/*.yml — do not edit by hand.\n\
             // Regenerate: KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core mode\n\
             import type {{ ModeSchemaManifest }} from \"../core/types.ts\";\n\n\
             export const BUILTIN_MODE_SCHEMAS: readonly ModeSchemaManifest[] = {json};\n"
        );
        if std::env::var_os("KEYSTAVE_WRITE_GENERATED").is_some() {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).expect("mkdir");
            }
            fs::write(&path, &expected).expect("write generated HUD modes");
        }
        let actual = fs::read_to_string(&path).unwrap_or_default();
        assert!(
            actual == expected,
            "{} is stale; regenerate it with `KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core mode`",
            path.display()
        );
    }

    #[test]
    fn user_mode_library_crud_refuses_builtins_and_extends_dependents() {
        let tmp = tempfile::TempDir::new().unwrap();
        let home = tmp.path();

        let builtin_draft = r#"
schema: 1
id: decision_os
name: { zh: 覆盖, en: Override }
"#;
        assert!(
            ModeSchema::save_user_library_mode_in_home(home, builtin_draft).is_err(),
            "built-in IDs must not be overwritten in user mode library"
        );
        let core_draft = r#"
schema: 1
id: _core
name: Core
"#;
        assert!(ModeSchema::save_user_library_mode_in_home(home, core_draft).is_err());

        let base_draft = r#"
schema: 1
id: clinical_triage
extends: _core
name: { zh: 临床分诊, en: Clinical Triage }
description: { zh: 诊疗归因与复盘, en: Clinical triage and outcome review }
entity_label: { zh: 患者/指标, en: Patient / Biomarker }
kinds:
  主诉: { class: evidence, aliases: [complaint], label: { zh: 主诉, en: Complaint } }
  鉴别: { class: claim, aliases: [differential], label: { zh: 鉴别, en: Differential } }
  医嘱: { class: decision, aliases: [order], label: { zh: 医嘱, en: Order } }
  转归: { class: outcome, aliases: [prognosis], label: { zh: 转归, en: Outcome } }
"#;
        let saved = ModeSchema::save_user_library_mode_in_home(home, base_draft).unwrap();
        assert_eq!(saved.id, "clinical_triage");
        assert_eq!(saved.source, "user");
        assert!(saved.kind_count >= 4);

        let child_draft = r#"
schema: 1
id: clinical_icu
extends: clinical_triage
name: { zh: ICU 分诊, en: ICU Triage }
kinds:
  监护指标: { class: evidence, label: { zh: 监护指标, en: ICU Vital } }
"#;
        ModeSchema::save_user_library_mode_in_home(home, child_draft).unwrap();
        let child =
            ModeSchema::parse_and_resolve_yaml_with_home(child_draft, None, Some(home)).unwrap();
        assert_eq!(child.resolve_kind("主诉").class, NodeClass::Evidence);
        assert_eq!(child.resolve_kind("监护指标").class, NodeClass::Evidence);

        // Refuses deleting parent while child extends it
        assert!(ModeSchema::delete_user_library_mode_in_home(home, "clinical_triage").is_err());
        ModeSchema::delete_user_library_mode_in_home(home, "clinical_icu").unwrap();
        ModeSchema::delete_user_library_mode_in_home(home, "clinical_triage").unwrap();
        assert!(ModeSchema::list_user_library_modes_in_home(home)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn semantic_id_prefix_resolves_chinese_mode_kinds_deterministically() {
        let adr = ModeSchema::builtin("adr_architect").unwrap();
        assert_eq!(adr.resolve_kind("现象").class.id_prefix(), "f");
        assert_eq!(adr.resolve_kind("根因").class.id_prefix(), "c");
        assert_eq!(adr.resolve_kind("排查").class.id_prefix(), "q");
        assert_eq!(adr.resolve_kind("权宜").class.id_prefix(), "o");
        assert_eq!(adr.resolve_kind("决议").class.id_prefix(), "d");
        assert_eq!(adr.resolve_kind("修复").class.id_prefix(), "r");
        assert_eq!(adr.resolve_kind("SLO").class.id_prefix(), "g");
        assert_eq!(adr.resolve_kind("红线").class.id_prefix(), "p");
        assert_eq!(adr.resolve_kind("未声明自定义词").class.id_prefix(), "n");
    }
}
