//! The only network boundary in semantic recall. Bulk sync and recall share the
//! persisted enablement and credential checks. The explicit connection probe
//! uses its own short input and can test unsaved settings.

use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{KeystaveError, Result};

use super::clip_text;
use super::codec::normalize_unit_f32;
use super::config::{
    check_transport_security, is_loopback_http_url, load_semantic_config,
    source_index_consent_granted, SemanticConfigOverride, SemanticProviderKind,
    SemanticRecallConfig,
};
use super::credentials::resolve_authorized_api_key;

const MAX_HTTP_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
/// Strictly below the desktop plugin `timeoutMs` (`3_000ms`) so healthy local models never trip
/// the circuit breaker on combined inline-catchup + query embedding calls.
const RECALL_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_200);
const RECALL_GLOBAL_TIMEOUT: Duration = Duration::from_millis(2_200);
const SYNC_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const SYNC_GLOBAL_TIMEOUT: Duration = Duration::from_secs(30);
const TEST_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const TEST_GLOBAL_TIMEOUT: Duration = Duration::from_secs(12);

pub(super) struct EmbeddingClient {
    config: SemanticRecallConfig,
    normalized_url: String,
    api_key: Option<String>,
}

impl EmbeddingClient {
    pub(super) fn for_project(
        project_root: &Path,
        ks_home: &Path,
        override_cfg: Option<&SemanticConfigOverride>,
    ) -> Result<Option<Self>> {
        let saved = load_semantic_config(ks_home, Some(project_root));
        if !saved.enabled {
            return Ok(None);
        }
        let mut config = saved.clone();
        if let Some(ov) = override_cfg {
            config.apply_override(ov);
            config.enabled = saved.enabled;
        }
        if config.index_sources && !source_index_consent_granted(ks_home, project_root) {
            config.index_sources = false;
        }
        let normalized_url = config.normalized_base_url()?;
        let (api_key, _) = resolve_authorized_api_key(
            ks_home,
            Some(project_root),
            &saved,
            &config,
            &normalized_url,
            None,
        )?;
        check_transport_security(config.provider, &normalized_url, api_key.is_some())?;
        Ok(Some(Self {
            config,
            normalized_url,
            api_key,
        }))
    }

    pub(super) fn config(&self) -> &SemanticRecallConfig {
        &self.config
    }

    pub(super) fn normalized_url(&self) -> &str {
        &self.normalized_url
    }

    pub(super) fn embed_for_sync(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        self.embed(texts, SYNC_CONNECT_TIMEOUT, SYNC_GLOBAL_TIMEOUT)
    }

    pub(super) fn embed_for_recall(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        self.embed(texts, RECALL_CONNECT_TIMEOUT, RECALL_GLOBAL_TIMEOUT)
    }

    fn embed(
        &self,
        texts: &[String],
        connect_timeout: Duration,
        global_timeout: Duration,
    ) -> Result<Vec<Vec<f32>>> {
        embed_texts(
            self.config.provider,
            &self.normalized_url,
            &self.config.model,
            self.api_key.as_deref(),
            texts,
            connect_timeout,
            global_timeout,
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticTestResult {
    pub ok: bool,
    pub provider: SemanticProviderKind,
    pub model: String,
    pub dims: usize,
    pub latency_ms: u64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

/// Probes connectivity and model availability using one tiny embedding request.
/// Anti-exfiltration rule: persisted secrets and `api_key_env` are attached ONLY when the draft
/// `(provider, normalized_base_url)` matches the persisted config (unless `draft_api_key` is
/// explicitly supplied by the user).
pub fn test_semantic_connection(
    ks_home: &Path,
    project_root: Option<&Path>,
    override_cfg: Option<&SemanticConfigOverride>,
    draft_api_key: Option<&str>,
) -> SemanticTestResult {
    let saved = load_semantic_config(ks_home, project_root);
    let mut effective = saved.clone();
    if let Some(ov) = override_cfg {
        effective.apply_override(ov);
    }
    let started = Instant::now();

    let norm_url = match effective.normalized_base_url() {
        Ok(u) => u,
        Err(err) => {
            return SemanticTestResult {
                ok: false,
                provider: effective.provider,
                model: effective.model,
                dims: 0,
                latency_ms: started.elapsed().as_millis() as u64,
                message: err.to_string(),
                hint: None,
            };
        }
    };

    let api_key = match resolve_authorized_api_key(
        ks_home,
        project_root,
        &saved,
        &effective,
        &norm_url,
        draft_api_key,
    ) {
        Ok((k, _)) => k,
        Err(err) => {
            return SemanticTestResult {
                ok: false,
                provider: effective.provider,
                model: effective.model,
                dims: 0,
                latency_ms: started.elapsed().as_millis() as u64,
                message: err.to_string(),
                hint: None,
            };
        }
    };

    let probe = vec!["keystave semantic recall probe".to_string()];
    match embed_texts(
        effective.provider,
        &norm_url,
        &effective.model,
        api_key.as_deref(),
        &probe,
        TEST_CONNECT_TIMEOUT,
        TEST_GLOBAL_TIMEOUT,
    ) {
        Ok(vecs) => {
            let dims = vecs.first().map_or(0, Vec::len);
            SemanticTestResult {
                ok: true,
                provider: effective.provider,
                model: effective.model,
                dims,
                latency_ms: started.elapsed().as_millis() as u64,
                message: format!("Connected ({dims}-dim vectors)"),
                hint: None,
            }
        }
        Err(err) => {
            let msg = err.to_string();
            let hint = match effective.provider {
                SemanticProviderKind::Ollama => format_ollama_hint(&effective.model, &msg),
                SemanticProviderKind::OpenaiCompat => {
                    if api_key.is_none() && !is_loopback_http_url(&norm_url) {
                        Some(
                            "Provide a dedicated Embedding API Key, set apiKeyEnv, or use a same-origin BYOK endpoint."
                                .to_string(),
                        )
                    } else {
                        None
                    }
                }
            };
            SemanticTestResult {
                ok: false,
                provider: effective.provider,
                model: effective.model,
                dims: 0,
                latency_ms: started.elapsed().as_millis() as u64,
                message: msg,
                hint,
            }
        }
    }
}

fn build_http_agent(connect_timeout: Duration, global_timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(connect_timeout))
        .timeout_global(Some(global_timeout))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into()
}

fn read_http_body(response: &mut ureq::http::Response<ureq::Body>) -> Result<String> {
    response
        .body_mut()
        .with_config()
        .limit(MAX_HTTP_RESPONSE_BYTES)
        .lossy_utf8(true)
        .read_to_string()
        .map_err(|e| KeystaveError::InvalidInput(format!("Failed reading embedding response: {e}")))
}

fn extract_error_snippet(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v
            .get("error")
            .and_then(|e| {
                e.as_str()
                    .or_else(|| e.get("message").and_then(Value::as_str))
            })
            .or_else(|| v.get("message").and_then(Value::as_str))
        {
            return clip_text(msg.trim(), 240);
        }
    }
    clip_text(body.trim(), 240)
}

fn format_ollama_hint(model: &str, err_text: &str) -> Option<String> {
    let lower = err_text.to_ascii_lowercase();
    if lower.contains("not found") || lower.contains("pull") || lower.contains("404") {
        return Some(format!(
            "Model `{model}` is not pulled locally yet. Run: ollama pull {model}"
        ));
    }
    if lower.contains("connection refused")
        || lower.contains("timed out")
        || lower.contains("connect")
    {
        return Some(
            "Make sure Ollama is running locally (default http://127.0.0.1:11434).".into(),
        );
    }
    None
}

/// Calls Ollama (`/api/embed` with `/api/embeddings` fallback) or OpenAI-compatible (`/v1/embeddings`)
/// to embed `texts` into unit-normalized `f32` vectors within a single deadline budget.
fn embed_texts(
    provider: SemanticProviderKind,
    normalized_base_url: &str,
    model: &str,
    api_key: Option<&str>,
    texts: &[String],
    connect_timeout: Duration,
    global_timeout: Duration,
) -> Result<Vec<Vec<f32>>> {
    if texts.is_empty() {
        return Ok(Vec::new());
    }
    let clean_model = model.trim();
    if clean_model.is_empty() {
        return Err(KeystaveError::InvalidInput(
            "Embedding model name cannot be empty".to_string(),
        ));
    }
    check_transport_security(provider, normalized_base_url, api_key.is_some())?;
    let deadline = Instant::now() + global_timeout;

    let raw_vectors = match provider {
        SemanticProviderKind::Ollama => embed_via_ollama(
            normalized_base_url,
            clean_model,
            texts,
            connect_timeout,
            deadline,
        )?,
        SemanticProviderKind::OpenaiCompat => {
            let agent = build_http_agent(connect_timeout, global_timeout);
            embed_via_openai_compat(&agent, normalized_base_url, clean_model, api_key, texts)?
        }
    };

    if raw_vectors.len() != texts.len() {
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding count mismatch: sent {}, received {}",
            texts.len(),
            raw_vectors.len()
        )));
    }
    let mut normalized = Vec::with_capacity(raw_vectors.len());
    let mut expected_dims: Option<usize> = None;
    for raw in raw_vectors {
        let unit = normalize_unit_f32(&raw)?;
        if let Some(d) = expected_dims {
            if unit.len() != d {
                return Err(KeystaveError::InvalidInput(format!(
                    "Inconsistent embedding dimensions in batch: expected {d}, got {}",
                    unit.len()
                )));
            }
        } else {
            expected_dims = Some(unit.len());
        }
        normalized.push(unit);
    }
    Ok(normalized)
}

fn remaining_timeout(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(|| KeystaveError::InvalidInput("Embedding request timed out".to_string()))
}

fn embed_via_ollama(
    base_url: &str,
    model: &str,
    texts: &[String],
    connect_timeout: Duration,
    deadline: Instant,
) -> Result<Vec<Vec<f32>>> {
    let rem = remaining_timeout(deadline)?;
    let agent = build_http_agent(connect_timeout.min(rem), rem);
    let url = format!("{base_url}/api/embed");
    let body = serde_json::to_vec(&json!({
        "model": model,
        "input": texts,
        "truncate": true,
    }))?;
    let mut resp = agent
        .post(&url)
        .header("Content-Type", "application/json")
        .send(body)
        .map_err(|e| KeystaveError::InvalidInput(format!("Ollama embed request failed: {e}")))?;
    let status = resp.status().as_u16();
    let text = read_http_body(&mut resp)?;

    if (200..300).contains(&status) {
        let val: Value = serde_json::from_str(&text)?;
        if let Some(arr) = val.get("embeddings").and_then(Value::as_array) {
            return parse_nested_f32_arrays(arr);
        }
        if let Some(single) = val.get("embedding").and_then(Value::as_array) {
            return Ok(vec![parse_f32_array(single)?]);
        }
        return Err(KeystaveError::InvalidInput(
            "Ollama /api/embed response missing `embeddings` array".to_string(),
        ));
    }

    // Fallback to legacy `/api/embeddings` ONLY if `/api/embed` endpoint itself is missing (404
    // without a model-not-found body), respecting the shared `deadline`.
    let snippet = extract_error_snippet(&text);
    if status == 404 && !snippet.to_ascii_lowercase().contains("model") {
        let legacy_url = format!("{base_url}/api/embeddings");
        let mut out = Vec::with_capacity(texts.len());
        for prompt in texts {
            let step_rem = remaining_timeout(deadline)?;
            let step_agent = build_http_agent(connect_timeout.min(step_rem), step_rem);
            let legacy_body = serde_json::to_vec(&json!({
                "model": model,
                "prompt": prompt,
            }))?;
            let mut lresp = step_agent
                .post(&legacy_url)
                .header("Content-Type", "application/json")
                .send(legacy_body)
                .map_err(|e| {
                    KeystaveError::InvalidInput(format!(
                        "Ollama legacy /api/embeddings failed: {e}"
                    ))
                })?;
            let lstatus = lresp.status().as_u16();
            let ltext = read_http_body(&mut lresp)?;
            if !(200..300).contains(&lstatus) {
                let lsnip = extract_error_snippet(&ltext);
                return Err(KeystaveError::InvalidInput(format!(
                    "Ollama HTTP {lstatus}: {lsnip}"
                )));
            }
            let lval: Value = serde_json::from_str(&ltext)?;
            let arr = lval
                .get("embedding")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    KeystaveError::InvalidInput(
                        "Ollama /api/embeddings response missing `embedding`".to_string(),
                    )
                })?;
            out.push(parse_f32_array(arr)?);
        }
        return Ok(out);
    }

    Err(KeystaveError::InvalidInput(format!(
        "Ollama HTTP {status}: {snippet}"
    )))
}

fn openai_embeddings_url(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if base.ends_with("/embeddings") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/embeddings")
    } else {
        format!("{base}/v1/embeddings")
    }
}

fn embed_via_openai_compat(
    agent: &ureq::Agent,
    base_url: &str,
    model: &str,
    api_key: Option<&str>,
    texts: &[String],
) -> Result<Vec<Vec<f32>>> {
    let url = openai_embeddings_url(base_url);
    let body = serde_json::to_vec(&json!({
        "model": model,
        "input": texts,
        "encoding_format": "float",
    }))?;
    let mut req = agent.post(&url).header("Content-Type", "application/json");
    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        req = req.header("Authorization", &format!("Bearer {key}"));
    }
    let mut resp = req
        .send(body)
        .map_err(|e| KeystaveError::InvalidInput(format!("Embedding API request failed: {e}")))?;
    let status = resp.status().as_u16();
    let text = read_http_body(&mut resp)?;
    if !(200..300).contains(&status) {
        let snippet = extract_error_snippet(&text);
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding API HTTP {status}: {snippet}"
        )));
    }
    let val: Value = serde_json::from_str(&text)?;
    let data = val.get("data").and_then(Value::as_array).ok_or_else(|| {
        KeystaveError::InvalidInput("Embedding API response missing `data` array".to_string())
    })?;
    if data.len() != texts.len() {
        return Err(KeystaveError::InvalidInput(format!(
            "Embedding API count mismatch: sent {}, received {}",
            texts.len(),
            data.len()
        )));
    }

    // Strict bijection check on `data[].index` (reject duplicates, negative, or out-of-range indices).
    let mut ordered: Vec<Option<Vec<f32>>> = vec![None; texts.len()];
    for (fallback_idx, item) in data.iter().enumerate() {
        let idx = match item.get("index") {
            None => fallback_idx,
            Some(v) => {
                let raw = v.as_u64().ok_or_else(|| {
                    KeystaveError::InvalidInput(
                        "Embedding API item has invalid non-integer `index`".to_string(),
                    )
                })?;
                usize::try_from(raw).map_err(|_| {
                    KeystaveError::InvalidInput("Embedding API item `index` out of range".into())
                })?
            }
        };
        if idx >= texts.len() {
            return Err(KeystaveError::InvalidInput(format!(
                "Embedding API item index {idx} out of bounds for batch of {}",
                texts.len()
            )));
        }
        if ordered[idx].is_some() {
            return Err(KeystaveError::InvalidInput(format!(
                "Embedding API returned duplicate index {idx}"
            )));
        }
        let emb_arr = item
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                KeystaveError::InvalidInput(
                    "Embedding API item missing `embedding` array".to_string(),
                )
            })?;
        ordered[idx] = Some(parse_f32_array(emb_arr)?);
    }

    ordered
        .into_iter()
        .enumerate()
        .map(|(idx, slot)| {
            slot.ok_or_else(|| {
                KeystaveError::InvalidInput(format!("Embedding API response missing index {idx}"))
            })
        })
        .collect()
}

fn parse_f32_array(arr: &[Value]) -> Result<Vec<f32>> {
    let mut out = Vec::with_capacity(arr.len());
    for v in arr {
        let n = v.as_f64().ok_or_else(|| {
            KeystaveError::InvalidInput("Embedding array contains a non-numeric value".to_string())
        })?;
        out.push(n as f32);
    }
    Ok(out)
}

fn parse_nested_f32_arrays(arr: &[Value]) -> Result<Vec<Vec<f32>>> {
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let inner = item.as_array().ok_or_else(|| {
            KeystaveError::InvalidInput("Embedding batch contains a non-array entry".to_string())
        })?;
        out.push(parse_f32_array(inner)?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openai_urls_keep_an_existing_version_prefix() {
        assert_eq!(
            openai_embeddings_url("https://api.openai.com/v1"),
            "https://api.openai.com/v1/embeddings"
        );
        assert_eq!(
            openai_embeddings_url("https://api.siliconflow.cn"),
            "https://api.siliconflow.cn/v1/embeddings"
        );
    }
}
