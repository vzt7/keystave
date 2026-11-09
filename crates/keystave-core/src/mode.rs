use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::templates;

/// The built-in domain modes: `ModeSchema::builtin` knows them and `Vault::init` writes each to
/// `.keystave/modes/<id>.yml`. A vault may add its own modes as further files there.
pub const BUILTIN_MODE_IDS: [&str; 10] = [
    "universal_core",
    "self_mastery",
    "decision_os",
    "relationship_bond",
    "kinship_chronicle",
    "venture_decision",
    "research_inquiry",
    "knowledge_inquiry",
    "narrative_engine",
    "adr_architect",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayerConfig {
    pub label: String,
    pub node_types: Vec<String>,
    #[serde(default)]
    pub default_folded: bool,
    #[serde(default = "default_mesh_shape")]
    pub mesh_shape: String,
    #[serde(default)]
    pub elevation_offset: f64,
}

fn default_mesh_shape() -> String {
    "sphere".to_string()
}

fn default_entity_label() -> String {
    "Entity".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeSchema {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default = "default_entity_label")]
    pub entity_label: String,
    pub layers: BTreeMap<u8, LayerConfig>,
    #[serde(default)]
    pub structuring_guide: String,
}

fn unknown_mode_error(mode_id: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!(
        "unknown domain mode \"{mode_id}\"; use one of {} or add .keystave/modes/{mode_id}.yml",
        BUILTIN_MODE_IDS.join(", ")
    ))
}

impl ModeSchema {
    /// Resolves a `node_type` (case-insensitive, supporting both Chinese semantic labels and English tags)
    /// to its layer number (1..=5) and `default_folded` setting.
    pub fn resolve_node_type(&self, node_type: &str) -> (u8, bool) {
        let lower = node_type.trim().to_ascii_lowercase();
        for (&layer_num, cfg) in &self.layers {
            if cfg
                .node_types
                .iter()
                .any(|t| t.trim().eq_ignore_ascii_case(&lower) || t.trim() == lower)
            {
                return (layer_num, cfg.default_folded);
            }
        }
        // Fallback universal mapping across all built-in modes & English aliases
        match lower.as_str() {
            "记录" | "痛点" | "症结" | "言行" | "口述" | "史料" | "局势" | "情报" | "信号"
            | "线索" | "实证" | "证据" | "经历" | "事实" | "往事" | "交集" | "摘录" | "见闻"
            | "设定" | "正史" | "fact" | "trigger" | "event" | "excerpt" | "evidence" | "canon"
            | "metric" | "incident" => (1, false),
            "剖析" | "盲区" | "归因" | "底色" | "诉求" | "渊源" | "世系" | "推演" | "博弈"
            | "逻辑" | "推论" | "机制" | "假说" | "觉察" | "思考" | "心结" | "体悟" | "思辨"
            | "洞见" | "伏笔" | "暗线" | "note" | "reflection" | "bond" | "insight" | "claim"
            | "foreshadow" | "thread" | "hypothesis" => (2, false),
            "灵感" | "实验" | "尝试" | "磨合" | "试探" | "疑云" | "变数" | "风险" | "设想"
            | "疑点" | "盲点" | "猜想" | "闪念" | "纠结" | "轶事" | "未言" | "存疑" | "脑洞"
            | "废案" | "idea" | "impulse" | "memory" | "question" | "draft" | "workaround" => {
                (3, true)
            }
            "定夺" | "验证" | "复盘" | "分寸" | "边界" | "默契" | "考证" | "拍板" | "操作"
            | "决策" | "定论" | "真相" | "结论" | "抉择" | "蜕变" | "决定" | "结果" | "转折"
            | "约定" | "新解" | "名场面" | "回收" | "decision" | "outcome" | "practice"
            | "turning_point" | "synthesis" | "conclusion" | "scene" | "payoff" | "milestone" => {
                (4, false)
            }
            "准则" | "内化" | "识人经" | "家训" | "纪律" | "铁律" | "模型" | "定律" | "心法"
            | "原则" | "家风" | "相处之道" | "通识" | "母题" | "法则" | "人物小传"
            | "principle" | "mindset" | "heritage" | "wisdom" | "framework" | "world_lore"
            | "guideline" => (5, false),
            _ => infer_custom_tag_layer(&lower),
        }
    }

    /// Whether `mode_id` names a mode `vault_root` can load: a built-in, or a custom
    /// `.keystave/modes/<id>.yml`. Ids are `[a-z0-9_-]`, so a path never counts.
    pub fn is_known(vault_root: &Path, mode_id: &str) -> bool {
        let valid_id = !mode_id.is_empty()
            && mode_id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-');
        valid_id
            && (BUILTIN_MODE_IDS.contains(&mode_id)
                || vault_root
                    .join(".keystave")
                    .join("modes")
                    .join(format!("{mode_id}.yml"))
                    .is_file())
    }

    /// Refuses a mode a write names when [`Self::is_known`] does not know it, listing the
    /// built-ins. Reads never call this: a hand-written unknown mode still loads (as
    /// `decision_os`) and `Vault::overview` reports it in `unknown_modes`.
    pub fn require_known(vault_root: &Path, mode_id: &str) -> Result<()> {
        if Self::is_known(vault_root, mode_id) {
            return Ok(());
        }
        Err(unknown_mode_error(mode_id))
    }

    /// Like [`Self::require_known`] for a vault that does not exist yet (a new project), which can
    /// only use the built-ins.
    pub fn require_builtin(mode_id: &str) -> Result<()> {
        if BUILTIN_MODE_IDS.contains(&mode_id) {
            return Ok(());
        }
        Err(unknown_mode_error(mode_id))
    }

    pub fn load_from_vault(vault_root: &Path, mode_id: &str) -> Result<Self> {
        let mode_path = vault_root
            .join(".keystave")
            .join("modes")
            .join(format!("{mode_id}.yml"));
        if mode_path.exists() {
            let raw = fs::read_to_string(mode_path)?;
            let schema: ModeSchema = serde_yaml::from_str(&raw)?;
            return Ok(schema);
        }
        Self::builtin(mode_id)
    }

    pub fn builtin(mode_id: &str) -> Result<Self> {
        let raw = match mode_id {
            "universal_core" => templates::MODE_UNIVERSAL_CORE_YML,
            "self_mastery" => templates::MODE_SELF_MASTERY_YML,
            "relationship_bond" => templates::MODE_RELATIONSHIP_BOND_YML,
            "kinship_chronicle" => templates::MODE_KINSHIP_CHRONICLE_YML,
            "venture_decision" => templates::MODE_VENTURE_DECISION_YML,
            "research_inquiry" => templates::MODE_RESEARCH_INQUIRY_YML,
            "knowledge_inquiry" => templates::MODE_KNOWLEDGE_INQUIRY_YML,
            "narrative_engine" => templates::MODE_NARRATIVE_ENGINE_YML,
            "adr_architect" => templates::MODE_ADR_ARCHITECT_YML,
            _ => templates::MODE_DECISION_OS_YML,
        };
        let schema: ModeSchema = serde_yaml::from_str(raw)?;
        Ok(schema)
    }
}

/// Infers a 1..=5 layer for user-defined custom tags (e.g., `[体检]`, `[旅途]`, `[养生铁律]`).
fn infer_custom_tag_layer(tag: &str) -> (u8, bool) {
    if [
        "准则", "心法", "原则", "家训", "家风", "纪律", "铁律", "法则", "之道", "经", "模型",
        "通识", "定律", "箴言", "规矩", "规范", "红线",
    ]
    .iter()
    .any(|kw| tag.contains(kw))
    {
        return (5, false);
    }
    if [
        "定夺",
        "抉择",
        "决定",
        "拍板",
        "定论",
        "验证",
        "考证",
        "分寸",
        "边界",
        "转折",
        "突破",
        "蜕变",
        "结果",
        "方案",
        "操作",
        "行动",
        "共识",
        "决议",
        "里程碑",
        "修复",
    ]
    .iter()
    .any(|kw| tag.contains(kw))
    {
        return (4, false);
    }
    if [
        "灵感", "闪念", "实验", "尝试", "试探", "磨合", "疑云", "疑点", "变数", "风险", "存疑",
        "脑洞", "猜想", "梦境", "备选", "待查", "排查", "权宜",
    ]
    .iter()
    .any(|kw| tag.contains(kw))
    {
        return (3, true);
    }
    if [
        "剖析", "归因", "盲区", "底色", "渊源", "推演", "博弈", "推论", "机制", "思辨", "觉察",
        "思考", "心结", "伏笔", "暗线", "复盘", "分析", "原因", "根因", "假说",
    ]
    .iter()
    .any(|kw| tag.contains(kw))
    {
        return (2, false);
    }
    (2, false)
}
