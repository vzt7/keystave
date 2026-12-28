//! Shared by the release packager and the desktop's monthly refresh. Only public
//! picker metadata and discrete reasoning levels survive the projection.
use anyhow::{ensure, Context, Result};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    io::Read,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const INDEX: &str = "https://models.dev/api.json";
// Subscription providers are absent from v1, even with an explicit include.
const CODEX: &str = "https://models.dev/experimental/v2.0/providers/openai-codex.json";
const MAX_BYTES: u64 = 48 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub updated_at: u64,
    pub providers: BTreeMap<String, Provider>,
    pub effort: BTreeMap<String, EffortProvider>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Provider {
    pub name: String,
    pub models: Vec<CatalogModel>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffortProvider {
    pub api: Option<String>,
    pub models: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub reasoning: bool,
    pub tool_call: bool,
    pub context: u64,
    pub release_date: String,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn download() -> Result<Snapshot> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .max_redirects(0)
        .build()
        .into();
    let get = |url: &str| -> Result<Value> {
        let mut response = agent.get(url).call()?;
        ensure!(
            response.status().is_success(),
            "models.dev returned {}",
            response.status()
        );
        let body = response
            .body_mut()
            .with_config()
            .limit(MAX_BYTES)
            .read_to_vec()?;
        Ok(serde_json::from_slice(&body)?)
    };
    let index = get(INDEX)?;
    let codex = get(CODEX)?;
    Snapshot::project(&index, &codex, now())
}

impl Snapshot {
    pub fn project(index: &Value, codex: &Value, updated_at: u64) -> Result<Self> {
        ensure!(codex["id"] == "openai-codex", "Unexpected Codex provider");
        let mut providers = BTreeMap::new();
        let mut effort = BTreeMap::new();
        let all = index.as_object().context("Expected a provider index")?;
        for (id, entry) in all
            .iter()
            .map(|(k, v)| (k.as_str(), v))
            .chain([("openai-codex", codex)])
        {
            let mut models = Vec::new();
            let mut levels = BTreeMap::new();
            let v2 = id == "openai-codex";
            for (key, m) in entry["models"]
                .as_object()
                .context("Missing provider models")?
            {
                if m.pointer("/modalities/output")
                    .and_then(Value::as_array)
                    .is_some_and(|out| !out.iter().any(|o| o == "text"))
                {
                    continue;
                }
                let model = m["id"].as_str().unwrap_or(key);
                let capabilities = if v2 { &m["capabilities"] } else { m };
                let reasoning = &capabilities["reasoning"];
                let values = if v2 {
                    reasoning.get("effort")
                } else {
                    m["reasoning_options"]
                        .as_array()
                        .and_then(|opts| opts.iter().find(|o| o["type"] == "effort"))
                        .and_then(|o| o.get("values"))
                };
                let mut options = Vec::new();
                for level in values
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    if matches!(
                        level,
                        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
                    ) && !options.iter().any(|v| v == level)
                    {
                        options.push(level.to_owned());
                    }
                }
                // Keep an explicit empty list so toggle/budget-only endpoints
                // cannot inherit a different provider's settings for this ID.
                levels.insert(model.to_owned(), options);
                models.push(CatalogModel {
                    id: model.to_owned(),
                    name: m["name"].as_str().unwrap_or(model).to_owned(),
                    reasoning: reasoning
                        .as_bool()
                        .or_else(|| reasoning["supported"].as_bool())
                        .unwrap_or(false),
                    tool_call: capabilities["tool_call"].as_bool().unwrap_or(false),
                    context: m
                        .pointer("/limit/context")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    release_date: m["release_date"].as_str().unwrap_or("").to_owned(),
                });
            }
            models.sort_by(|a, b| b.release_date.cmp(&a.release_date).then(a.id.cmp(&b.id)));
            providers.insert(
                id.to_owned(),
                Provider {
                    name: entry["name"].as_str().unwrap_or(id).to_owned(),
                    models,
                },
            );
            effort.insert(
                id.to_owned(),
                EffortProvider {
                    api: entry["api"].as_str().map(String::from),
                    models: levels,
                },
            );
        }
        let snapshot = Self {
            updated_at,
            providers,
            effort,
        };
        snapshot.validate()?;
        Ok(snapshot)
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            self.updated_at > 0 && self.providers.keys().eq(self.effort.keys()),
            "Incomplete model catalog"
        );
        for id in ["openai", "openai-codex"] {
            let models = &self.effort.get(id).context("Missing provider")?.models;
            ensure!(
                models.values().any(|v| v.len() >= 2) && !self.providers[id].models.is_empty(),
                "Missing {id} effort levels"
            );
        }
        Ok(())
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        let mut gzip = GzEncoder::new(Vec::new(), Compression::default());
        serde_json::to_writer(&mut gzip, self)?;
        Ok(gzip.finish()?)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        let mut json = Vec::new();
        GzDecoder::new(bytes)
            .take(MAX_BYTES + 1)
            .read_to_end(&mut json)?;
        ensure!(json.len() as u64 <= MAX_BYTES, "Catalog too large");
        let snapshot: Self = serde_json::from_slice(&json)?;
        snapshot.validate()?;
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn projects_discrete_levels_only_and_keeps_provider_differences() {
        let index = json!({"openai":{"env":["EXCLUDE_ME"],"models":{
            "shared":{"reasoning":true,"reasoning_options":[{"type":"toggle"},{"type":"effort","values":["none","low","high","high","unexpected"]}]},
            "toggle":{"reasoning":true,"reasoning_options":[{"type":"toggle"}]},
            "budget":{"reasoning":true,"reasoning_options":[{"type":"budget_tokens"}]},
            "embed":{"modalities":{"output":["embedding"]}}
        }}});
        let codex = json!({"id":"openai-codex","models":{
            "shared":{"capabilities":{"reasoning":{"supported":true,"effort":["low","high"]}}}
        }});
        let packaged = Snapshot::project(&index, &codex, 123).unwrap();
        let bytes = packaged.encode().unwrap();
        let s = Snapshot::decode(&bytes).unwrap();
        assert_eq!(s.updated_at, 123);
        let levels = &s.effort["openai"].models;
        assert_eq!(levels["shared"], ["none", "low", "high"]);
        assert!(levels["toggle"].is_empty() && levels["budget"].is_empty());
        assert!(!levels.contains_key("embed"));
        assert_eq!(s.effort["openai-codex"].models["shared"], ["low", "high"]);
        assert!(!serde_json::to_string(&s).unwrap().contains("EXCLUDE_ME"));
        assert!(Snapshot::decode(&bytes[..bytes.len() - 2]).is_err());
        assert!(Snapshot::project(&index, &json!({}), 124).is_err());
    }
}
