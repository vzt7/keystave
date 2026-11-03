//! models.dev catalog for the BYOK settings model picker.
//!
//! The host fetches the public `https://models.dev/api.json` (a fixed URL, no key, nothing sent
//! but the request itself), keeps it in memory for a few hours, and hands the webview only the
//! trimmed model entries of the provider the settings form points at.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{bail, Result};
use serde::Serialize;
use serde_json::Value;

const CATALOG_URL: &str = "https://models.dev/api.json";
const FETCH_TIMEOUT: Duration = Duration::from_secs(45);
const CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const MAX_CATALOG_BYTES: u64 = 48 * 1024 * 1024;

static CACHE: Mutex<Option<(Instant, Arc<Value>)>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub reasoning: bool,
    pub tool_call: bool,
    /// Context window in tokens, `0` when models.dev does not say.
    pub context: u64,
    pub release_date: String,
}

#[derive(Debug, Default, Serialize)]
pub struct CatalogResult {
    /// The models.dev provider id the form matched (`deepseek`, `openrouter`, ...), if any.
    pub provider_id: Option<String>,
    pub provider_name: String,
    pub models: Vec<CatalogModel>,
}

/// The models.dev entries for the provider the settings form describes (empty when none matches,
/// e.g. a local Ollama or LM Studio endpoint, whose models only the endpoint itself can list).
pub fn catalog_models(provider: &str, base_url: &str) -> Result<CatalogResult> {
    let catalog = load_catalog()?;
    Ok(resolve(&catalog, provider, base_url))
}

fn load_catalog() -> Result<Arc<Value>> {
    if let Some((fetched_at, catalog)) = CACHE.lock().map_err(|_| poisoned())?.as_ref() {
        if fetched_at.elapsed() < CACHE_TTL {
            return Ok(Arc::clone(catalog));
        }
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(FETCH_TIMEOUT))
        .http_status_as_error(false)
        .build()
        .into();
    let mut response = agent.get(CATALOG_URL).call()?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        bail!("models.dev answered HTTP {status}");
    }
    let text = response
        .body_mut()
        .with_config()
        .limit(MAX_CATALOG_BYTES)
        .read_to_string()?;
    let catalog = Arc::new(serde_json::from_str::<Value>(&text)?);
    *CACHE.lock().map_err(|_| poisoned())? = Some((Instant::now(), Arc::clone(&catalog)));
    Ok(catalog)
}

fn poisoned() -> anyhow::Error {
    anyhow::anyhow!("models.dev cache lock poisoned")
}

fn resolve(catalog: &Value, provider: &str, base_url: &str) -> CatalogResult {
    let Some(provider_id) = match_provider(catalog, provider, base_url) else {
        return CatalogResult::default();
    };
    let entry = &catalog[&provider_id];
    CatalogResult {
        provider_name: entry["name"].as_str().unwrap_or(&provider_id).to_string(),
        models: provider_models(entry),
        provider_id: Some(provider_id),
    }
}

/// The models.dev provider behind the form: the official OpenAI / Anthropic entries, or for an
/// OpenAI-compatible endpoint the provider whose `api` URL has the same host as `base_url`.
fn match_provider(catalog: &Value, provider: &str, base_url: &str) -> Option<String> {
    let official = match provider.trim().to_ascii_lowercase().as_str() {
        "openai" => Some("openai"),
        "anthropic" => Some("anthropic"),
        _ => None,
    };
    if let Some(id) = official {
        return catalog.get(id).map(|_| id.to_string());
    }
    let host = url_host(base_url)?;
    if host == "localhost" || host.starts_with("127.") || host == "[::1]" || host == "0.0.0.0" {
        return None;
    }
    let base = base_url.trim().trim_end_matches('/');
    let mut same_host: Vec<(&String, &str)> = catalog
        .as_object()?
        .iter()
        .filter_map(|(id, entry)| Some((id, entry.get("api")?.as_str()?)))
        .filter(|(_, api)| url_host(api).as_deref() == Some(host.as_str()))
        .collect();
    // An exact URL match wins (e.g. `siliconflow` vs `siliconflow-cn` share no host, but plans
    // such as `alibaba` / `alibaba-coding-plan` can); otherwise the shortest provider id.
    same_host.sort_by_key(|(id, api)| (api.trim_end_matches('/') != base, id.len()));
    same_host.first().map(|(id, _)| (*id).clone())
}

fn url_host(url: &str) -> Option<String> {
    let rest = url.trim().split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let host = if host.starts_with('[') {
        host.split_inclusive(']').next()?
    } else {
        host.split(':').next()?
    };
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// Text-output models, newest release first.
fn provider_models(entry: &Value) -> Vec<CatalogModel> {
    let Some(models) = entry.get("models").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out: Vec<CatalogModel> = models
        .iter()
        .filter(|(_, m)| {
            m.pointer("/modalities/output")
                .and_then(Value::as_array)
                .is_none_or(|out| out.iter().any(|o| o == "text"))
        })
        .map(|(key, m)| {
            let id = m["id"].as_str().unwrap_or(key).to_string();
            CatalogModel {
                name: m["name"].as_str().unwrap_or(&id).to_string(),
                reasoning: m["reasoning"].as_bool().unwrap_or(false),
                tool_call: m["tool_call"].as_bool().unwrap_or(false),
                context: m
                    .pointer("/limit/context")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                release_date: m["release_date"].as_str().unwrap_or("").to_string(),
                id,
            }
        })
        .collect();
    out.sort_by(|a, b| b.release_date.cmp(&a.release_date).then(a.id.cmp(&b.id)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn catalog() -> Value {
        json!({
            "openai": { "name": "OpenAI", "models": {
                "gpt-old": { "id": "gpt-old", "name": "GPT Old", "release_date": "2024-01-01" },
                "gpt-new": { "id": "gpt-new", "name": "GPT New", "reasoning": true, "tool_call": true,
                    "release_date": "2026-05-01", "limit": { "context": 400000 } },
                "embed": { "id": "embed", "modalities": { "input": ["text"], "output": ["embedding"] } }
            }},
            "anthropic": { "name": "Anthropic", "models": {} },
            "deepseek": { "name": "DeepSeek", "api": "https://api.deepseek.com", "models": {
                "deepseek-chat": { "id": "deepseek-chat", "name": "DeepSeek Chat" }
            }},
            "alibaba": { "name": "Alibaba", "api": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "models": {} },
            "alibaba-coding-plan": { "name": "Plan", "api": "https://dashscope-intl.aliyuncs.com/apps/v1", "models": {} }
        })
    }

    #[test]
    fn official_providers_map_by_id() {
        let result = resolve(&catalog(), "openai", "https://proxy.example/v1");
        assert_eq!(result.provider_id.as_deref(), Some("openai"));
        let ids: Vec<_> = result.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["gpt-new", "gpt-old"],
            "embedding models are dropped"
        );
        assert_eq!(result.models[0].context, 400000);
        assert!(result.models[0].reasoning && result.models[0].tool_call);
    }

    #[test]
    fn compatible_endpoints_match_by_host() {
        let c = catalog();
        assert_eq!(
            match_provider(&c, "openai-compatible", "https://api.deepseek.com/v1").as_deref(),
            Some("deepseek")
        );
        assert_eq!(
            match_provider(
                &c,
                "openai-compatible",
                "https://dashscope-intl.aliyuncs.com/apps/v1/"
            )
            .as_deref(),
            Some("alibaba-coding-plan")
        );
        assert_eq!(
            match_provider(
                &c,
                "openai-compatible",
                "https://dashscope-intl.aliyuncs.com/x"
            )
            .as_deref(),
            Some("alibaba")
        );
        for local in [
            "http://127.0.0.1:11434/v1",
            "http://localhost:1234/v1",
            "not a url",
        ] {
            assert_eq!(
                match_provider(&c, "openai-compatible", local),
                None,
                "{local}"
            );
        }
        assert!(
            resolve(&c, "openai-compatible", "https://unknown.example/v1")
                .models
                .is_empty()
        );
    }

    #[test]
    fn hosts_ignore_scheme_port_credentials_and_case() {
        assert_eq!(
            url_host("https://User@API.Example.com:8443/v1").as_deref(),
            Some("api.example.com")
        );
        assert_eq!(url_host("http://[::1]:11434/v1").as_deref(), Some("[::1]"));
        assert_eq!(url_host("api.example.com"), None);
    }
}
