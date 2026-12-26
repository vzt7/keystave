//! The only network boundary in semantic recall. Bulk sync and recall share the
//! persisted enablement and credential checks. The explicit connection probe
//! uses its own short input and can test unsaved settings.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::embedding;
use crate::error::{KeystaveError, Result};

use super::codec::normalize_unit_f32;
use super::config::{
    check_transport_security, is_loopback_http_url, load_semantic_config, SemanticConfigOverride,
    SemanticProviderKind, SemanticRecallConfig,
};
use super::credentials::resolve_authorized_api_key;
use super::{clip_text, split_embedding_text_with_limit, EMBED_BATCH_SIZE};

const MIN_ADAPTIVE_CHUNK_CHARS: usize = 256;
// Leave room for a legacy Ollama 404 and one request per prompt, while
// bounding all retries and sub-window requests for each original batch.
const MAX_BATCH_REQUESTS: usize = EMBED_BATCH_SIZE + 8;

#[derive(Debug, Clone, Copy)]
pub(super) struct EmbedInput<'a> {
    purpose: embedding::Purpose,
    pub(super) prefix: &'a str,
    pub(super) body: &'a str,
}

impl<'a> EmbedInput<'a> {
    pub(super) fn document(profile: &super::profile::ModelProfile, body: &'a str) -> Self {
        Self {
            purpose: embedding::Purpose::Passage,
            prefix: profile.document_prefix,
            body,
        }
    }

    pub(super) fn query(profile: &super::profile::ModelProfile, body: &'a str) -> Self {
        Self {
            purpose: embedding::Purpose::Query,
            prefix: profile.query_prefix,
            body,
        }
    }

    fn format_for_wire(self) -> String {
        if self.prefix.is_empty() {
            return self.body.to_owned();
        }
        let trimmed = self.body.trim_start();
        let already = if self.prefix.starts_with("Instruct:") {
            trimmed
                .get(..9)
                .is_some_and(|head| head.eq_ignore_ascii_case("instruct:"))
        } else if self.prefix.is_ascii() {
            trimmed
                .get(..self.prefix.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(self.prefix))
        } else {
            trimmed.starts_with(self.prefix)
        };
        if already {
            return self.body.to_owned();
        }
        let mut out = String::with_capacity(self.prefix.len() + self.body.len());
        out.push_str(self.prefix);
        out.push_str(self.body);
        out
    }
}

enum EmbedCallError {
    ContextLength(KeystaveError),
    Other(KeystaveError),
}

fn is_context_length_error(status: u16, msg: &str) -> bool {
    if !matches!(status, 400 | 413 | 422) {
        return false;
    }
    let lower = msg.to_ascii_lowercase();
    [
        "context length",
        "maximum context",
        "exceeds the context",
        "too long",
        "token limit",
        "max_tokens",
        "input length",
        "sequence length",
        "exceeds maximum",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

const MAX_HTTP_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
/// Strictly below the desktop plugin `timeoutMs` (`3_000ms`) so healthy local models never trip
/// the circuit breaker on combined inline-catchup + query embedding calls.
const RECALL_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_200);
const RECALL_GLOBAL_TIMEOUT: Duration = Duration::from_millis(2_200);
const SYNC_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const SYNC_GLOBAL_TIMEOUT: Duration = Duration::from_secs(30);
const TEST_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const TEST_GLOBAL_TIMEOUT: Duration = Duration::from_secs(12);

pub(super) struct EmbeddingClient<'a> {
    config: SemanticRecallConfig,
    saved_model_key: String,
    normalized_url: String,
    api_key: Option<String>,
    project_root: &'a Path,
    ks_home: &'a Path,
    source: bool,
}

impl<'a> EmbeddingClient<'a> {
    pub(super) fn for_project(
        project_root: &'a Path,
        ks_home: &'a Path,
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
            // A queued request may contain stale UI settings. Overrides can
            // opt out, but cannot restore a revoked project or host grant.
            config.index_sources &= saved.index_sources;
        }
        // A queued webview request must never switch a local project to
        // network inference, or carry source consent across this boundary.
        if (saved.provider == SemanticProviderKind::Builtin)
            != (config.provider == SemanticProviderKind::Builtin)
        {
            return Err(KeystaveError::InvalidInput(
                "Embedding backend changed. Refresh the saved settings.".into(),
            ));
        }
        let (normalized_url, api_key) = if config.provider == SemanticProviderKind::Builtin {
            (String::new(), None)
        } else {
            let url = config.normalized_base_url()?;
            let (key, _) = resolve_authorized_api_key(
                ks_home,
                Some(project_root),
                &saved,
                &config,
                &url,
                None,
            )?;
            check_transport_security(config.provider, &url, key.is_some())?;
            (url, key)
        };
        Ok(Some(Self {
            saved_model_key: saved.model_key(),
            config,
            normalized_url,
            api_key,
            project_root,
            ks_home,
            source: false,
        }))
    }

    /// Every HTTP request carrying source text, including fallback requests,
    /// must still be authorized when it leaves the process.
    pub(super) fn for_source(mut self) -> Self {
        self.source = true;
        self
    }

    /// Stdio and desktop can change settings independently. Even an in-flight
    /// local write must not replace rows indexed by the newly selected backend.
    pub(super) fn settings_current(&self) -> bool {
        let current = load_semantic_config(self.ks_home, Some(self.project_root));
        current.enabled
            && current.model_key() == self.saved_model_key
            && (!self.source
                || (self.config.index_sources
                    && current.index_sources
                    && self.config.model_key() == self.saved_model_key))
    }

    pub(super) fn config(&self) -> &SemanticRecallConfig {
        &self.config
    }

    pub(super) fn normalized_url(&self) -> &str {
        &self.normalized_url
    }

    pub(super) fn local_model_missing(&self) -> bool {
        self.config.provider == SemanticProviderKind::Builtin
            && embedding::local_model_state(self.ks_home) != "ready"
    }

    pub(super) fn can_auto_index(&self) -> bool {
        self.config.can_auto_index(self.ks_home)
    }

    pub(super) fn prepare_for_sync(&self, cancel: Option<&AtomicBool>) -> Result<()> {
        if self.config.provider == SemanticProviderKind::Builtin {
            embedding::prepare(
                self.ks_home,
                cancel.unwrap_or(&AtomicBool::new(false)),
                false,
            )
            .map_err(local_error)?;
        }
        Ok(())
    }

    pub(super) fn embed_documents_for_sync(
        &self,
        texts: &[String],
        cancel_flag: Option<&AtomicBool>,
    ) -> Result<Vec<Vec<f32>>> {
        let profile = self.config.model_profile();
        let inputs: Vec<_> = texts
            .iter()
            .map(|text| EmbedInput::document(&profile, text))
            .collect();
        self.embed_inputs(
            &inputs,
            SYNC_CONNECT_TIMEOUT,
            SYNC_GLOBAL_TIMEOUT,
            cancel_flag,
        )
    }

    pub(super) fn embed_queries_for_recall(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        let profile = self.config.model_profile();
        let inputs: Vec<_> = texts
            .iter()
            .map(|text| EmbedInput::query(&profile, text))
            .collect();
        self.embed_inputs(&inputs, RECALL_CONNECT_TIMEOUT, RECALL_GLOBAL_TIMEOUT, None)
    }

    pub(super) fn embed_inputs_for_recall(
        &self,
        inputs: &[EmbedInput<'_>],
    ) -> Result<Vec<Vec<f32>>> {
        self.embed_inputs(inputs, RECALL_CONNECT_TIMEOUT, RECALL_GLOBAL_TIMEOUT, None)
    }

    fn embed_inputs(
        &self,
        inputs: &[EmbedInput<'_>],
        connect_timeout: Duration,
        global_timeout: Duration,
        cancel_flag: Option<&AtomicBool>,
    ) -> Result<Vec<Vec<f32>>> {
        let check = || {
            if cancel_flag.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                return Err(KeystaveError::InvalidInput("Embedding cancelled".into()));
            }
            if !self.settings_current() {
                return Err(KeystaveError::InvalidInput(
                    "Embedding authorization or model settings changed".into(),
                ));
            }
            Ok(())
        };
        if self.config.provider == SemanticProviderKind::Builtin {
            let deadline = Instant::now() + global_timeout;
            let mut vectors = Vec::with_capacity(inputs.len());
            for input in inputs {
                check()?;
                vectors.push(
                    embedding::retrieve(self.ks_home, input.body, input.purpose, deadline)
                        .map_err(local_error)?,
                );
            }
            check()?;
            return Ok(vectors);
        }
        embed_texts(
            &self.config,
            &self.normalized_url,
            self.api_key.as_deref(),
            inputs,
            connect_timeout,
            global_timeout,
            &check,
        )
    }
}

fn local_error(err: anyhow::Error) -> KeystaveError {
    KeystaveError::InvalidInput(format!("Built-in E5: {err}"))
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

    if effective.provider == SemanticProviderKind::Builtin {
        let result = if super::config::is_untrusted_project_ks_home(ks_home, project_root) {
            Err(anyhow::anyhow!("Invalid model cache location"))
        } else {
            embedding::prepare(ks_home, &AtomicBool::new(false), true).and_then(|_| {
                embedding::retrieve(
                    ks_home,
                    "keystave semantic recall probe",
                    embedding::Purpose::Query,
                    Instant::now() + TEST_GLOBAL_TIMEOUT,
                )
            })
        };
        return SemanticTestResult {
            ok: result.is_ok(),
            provider: effective.provider,
            model: effective.model,
            dims: result.as_ref().map_or(0, Vec::len),
            latency_ms: started.elapsed().as_millis() as u64,
            message: match result {
                Ok(_) => "Built-in E5 ready".into(),
                Err(err) => local_error(err).to_string(),
            },
            hint: None,
        };
    }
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

    let probe = [EmbedInput {
        purpose: embedding::Purpose::Query,
        prefix: "",
        body: "keystave semantic recall probe",
    }];
    match embed_texts(
        &effective,
        &norm_url,
        api_key.as_deref(),
        &probe,
        TEST_CONNECT_TIMEOUT,
        TEST_GLOBAL_TIMEOUT,
        &|| Ok(()),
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
                SemanticProviderKind::Builtin => None,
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

struct EmbeddingHttp<'a> {
    connect_timeout: Duration,
    deadline: Instant,
    before_send: &'a dyn Fn() -> Result<()>,
    requests_left: usize,
}

impl EmbeddingHttp<'_> {
    /// Keep authorization and deadline enforcement at the single outbound
    /// boundary, including individual legacy requests inside a batch.
    fn post(
        &mut self,
        url: &str,
        api_key: Option<&str>,
        body: Vec<u8>,
        operation: &str,
    ) -> Result<(u16, String)> {
        (self.before_send)()?;
        self.requests_left = self.requests_left.checked_sub(1).ok_or_else(|| {
            KeystaveError::InvalidInput("Embedding context length retry limit reached".into())
        })?;
        let remaining = remaining_timeout(self.deadline)?;
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(self.connect_timeout.min(remaining)))
            .timeout_global(Some(remaining))
            .max_redirects(0)
            .http_status_as_error(false)
            .build()
            .into();
        let mut req = agent.post(url).header("Content-Type", "application/json");
        if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
            req = req.header("Authorization", &format!("Bearer {key}"));
        }
        let mut resp = req
            .send(body)
            .map_err(|e| KeystaveError::InvalidInput(format!("{operation} failed: {e}")))?;
        Ok((resp.status().as_u16(), read_http_body(&mut resp)?))
    }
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
/// to embed `inputs` into unit-normalized `f32` vectors within a single deadline budget.
/// Reuse lower input and batch limits learned from context rejections across this call.
fn embed_texts(
    config: &SemanticRecallConfig,
    normalized_base_url: &str,
    api_key: Option<&str>,
    inputs: &[EmbedInput<'_>],
    connect_timeout: Duration,
    global_timeout: Duration,
    before_send: &dyn Fn() -> Result<()>,
) -> Result<Vec<Vec<f32>>> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let provider = config.provider;
    let clean_model = config.model.trim();
    if clean_model.is_empty() {
        return Err(KeystaveError::InvalidInput(
            "Embedding model name cannot be empty".to_string(),
        ));
    }
    check_transport_security(provider, normalized_base_url, api_key.is_some())?;
    let mut http = EmbeddingHttp {
        connect_timeout,
        deadline: Instant::now() + global_timeout,
        before_send,
        requests_left: 0,
    };

    // A long query can span multiple batches. A single deadline and dimension
    // check cover them all, so a failed tail never yields a partial result.
    let mut normalized = Vec::with_capacity(inputs.len());
    let mut limits = BatchLimits::default();
    for batch in inputs.chunks(EMBED_BATCH_SIZE) {
        http.requests_left = MAX_BATCH_REQUESTS;
        normalized.extend(limits.embed(batch, |texts| match provider {
            SemanticProviderKind::Builtin => Err(EmbedCallError::Other(
                KeystaveError::InvalidInput("Built-in E5 has no HTTP transport".into()),
            )),
            SemanticProviderKind::Ollama => {
                embed_via_ollama(&mut http, normalized_base_url, clean_model, texts)
            }
            SemanticProviderKind::OpenaiCompat => {
                embed_via_openai_compat(&mut http, normalized_base_url, clean_model, api_key, texts)
            }
        })?);
    }
    Ok(normalized)
}

struct BatchLimits {
    chars: usize,
    items: usize,
    dims: Option<usize>,
}

impl Default for BatchLimits {
    fn default() -> Self {
        Self {
            chars: super::EMBEDDING_CHUNK_CHARS,
            items: EMBED_BATCH_SIZE,
            dims: None,
        }
    }
}

impl BatchLimits {
    /// Shrink all pending inputs together, then pack the sub-windows back into
    /// full requests. Keep one result per original input, including when its
    /// sub-windows straddle requests. Never resubmit a completed input.
    fn embed(
        &mut self,
        batch: &[EmbedInput<'_>],
        mut send: impl FnMut(&[String]) -> std::result::Result<Vec<Vec<f32>>, EmbedCallError>,
    ) -> Result<Vec<Vec<f32>>> {
        let mut output = Vec::with_capacity(batch.len());
        'retry: while output.len() < batch.len() {
            let mut chunks = Vec::with_capacity(batch.len());
            for &item in &batch[output.len()..] {
                if item.body.len() <= self.chars {
                    chunks.push((item, true));
                    continue;
                }
                let overlap = (self.chars / 20).max(16);
                let windows = split_embedding_text_with_limit(item.body, self.chars, overlap);
                for (index, body) in windows.iter().enumerate() {
                    chunks.push((EmbedInput { body, ..item }, index + 1 == windows.len()));
                }
            }
            let mut sum: Vec<f32> = Vec::new();
            for request in chunks.chunks(self.items) {
                let texts: Vec<_> = request
                    .iter()
                    .map(|(input, _)| input.format_for_wire())
                    .collect();
                let vectors = match send(&texts) {
                    Ok(response) => response,
                    Err(EmbedCallError::Other(err)) => return Err(err),
                    Err(EmbedCallError::ContextLength(err)) => {
                        let longest = request
                            .iter()
                            .map(|(input, _)| input.body.chars().count())
                            .max()
                            .unwrap();
                        if longest > MIN_ADAPTIVE_CHUNK_CHARS {
                            self.chars = (longest / 2).max(MIN_ADAPTIVE_CHUNK_CHARS);
                        } else if request.len() > 1 {
                            // Provider may limit the combined tokens in one request.
                            self.items = request.len() / 2;
                        } else {
                            return Err(err);
                        }
                        // Re-split the original body of an unfinished input so
                        // failed attempts never accumulate extra overlapping tails.
                        continue 'retry;
                    }
                };
                if vectors.len() != request.len() {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Embedding count mismatch: sent {}, received {}",
                        request.len(),
                        vectors.len()
                    )));
                }
                for ((_, last), vector) in request.iter().zip(vectors) {
                    let unit = normalize_unit_f32(&vector)?;
                    let dims = self.dims.get_or_insert(unit.len());
                    if unit.len() != *dims {
                        return Err(KeystaveError::InvalidInput(format!(
                            "Inconsistent embedding dimensions in batch: expected {dims}, got {}",
                            unit.len()
                        )));
                    }
                    if sum.is_empty() && *last {
                        output.push(unit);
                    } else {
                        sum.resize(*dims, 0.0);
                        for (value, part) in sum.iter_mut().zip(unit) {
                            *value += part;
                        }
                        if *last {
                            output.push(normalize_unit_f32(&sum)?);
                            sum.clear();
                        }
                    }
                }
            }
        }
        Ok(output)
    }
}

fn remaining_timeout(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(|| KeystaveError::InvalidInput("Embedding request timed out".to_string()))
}

fn embed_via_ollama(
    http: &mut EmbeddingHttp<'_>,
    base_url: &str,
    model: &str,
    texts: &[String],
) -> std::result::Result<Vec<Vec<f32>>, EmbedCallError> {
    let url = format!("{base_url}/api/embed");
    let body = serde_json::to_vec(&json!({
        "model": model,
        "input": texts,
        "truncate": false,
    }))
    .map_err(|e| EmbedCallError::Other(e.into()))?;
    let (status, text) = http
        .post(&url, None, body, "Ollama embed request")
        .map_err(EmbedCallError::Other)?;

    if (200..300).contains(&status) {
        let val: Value =
            serde_json::from_str(&text).map_err(|e| EmbedCallError::Other(e.into()))?;
        if let Some(arr) = val.get("embeddings").and_then(Value::as_array) {
            return parse_nested_f32_arrays(arr).map_err(EmbedCallError::Other);
        }
        if let Some(single) = val.get("embedding").and_then(Value::as_array) {
            return Ok(vec![parse_f32_array(single).map_err(EmbedCallError::Other)?]);
        }
        return Err(EmbedCallError::Other(KeystaveError::InvalidInput(
            "Ollama /api/embed response missing `embeddings` array".to_string(),
        )));
    }

    // Fallback to legacy `/api/embeddings` ONLY if `/api/embed` endpoint itself is missing (404
    // without a model-not-found body), respecting the shared `deadline`.
    let snippet = extract_error_snippet(&text);
    if status == 404 && !snippet.to_ascii_lowercase().contains("model") {
        let legacy_url = format!("{base_url}/api/embeddings");
        let mut out = Vec::with_capacity(texts.len());
        for prompt in texts {
            let legacy_body = serde_json::to_vec(&json!({
                "model": model,
                "prompt": prompt,
                "truncate": false,
            }))
            .map_err(|e| EmbedCallError::Other(e.into()))?;
            let (lstatus, ltext) = http
                .post(
                    &legacy_url,
                    None,
                    legacy_body,
                    "Ollama legacy /api/embeddings",
                )
                .map_err(EmbedCallError::Other)?;
            if !(200..300).contains(&lstatus) {
                let lsnip = extract_error_snippet(&ltext);
                let err = KeystaveError::InvalidInput(format!("Ollama HTTP {lstatus}: {lsnip}"));
                return Err(if is_context_length_error(lstatus, &lsnip) {
                    EmbedCallError::ContextLength(err)
                } else {
                    EmbedCallError::Other(err)
                });
            }
            let lval: Value =
                serde_json::from_str(&ltext).map_err(|e| EmbedCallError::Other(e.into()))?;
            let arr = lval
                .get("embedding")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    EmbedCallError::Other(KeystaveError::InvalidInput(
                        "Ollama /api/embeddings response missing `embedding`".to_string(),
                    ))
                })?;
            out.push(parse_f32_array(arr).map_err(EmbedCallError::Other)?);
        }
        return Ok(out);
    }

    let err = KeystaveError::InvalidInput(format!("Ollama HTTP {status}: {snippet}"));
    Err(if is_context_length_error(status, &snippet) {
        EmbedCallError::ContextLength(err)
    } else {
        EmbedCallError::Other(err)
    })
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
    http: &mut EmbeddingHttp<'_>,
    base_url: &str,
    model: &str,
    api_key: Option<&str>,
    texts: &[String],
) -> std::result::Result<Vec<Vec<f32>>, EmbedCallError> {
    let url = openai_embeddings_url(base_url);
    let body = serde_json::to_vec(&json!({
        "model": model,
        "input": texts,
        "encoding_format": "float",
    }))
    .map_err(|e| EmbedCallError::Other(e.into()))?;
    let (status, text) = http
        .post(&url, api_key, body, "Embedding API request")
        .map_err(EmbedCallError::Other)?;
    if !(200..300).contains(&status) {
        let snippet = extract_error_snippet(&text);
        let err = KeystaveError::InvalidInput(format!("Embedding API HTTP {status}: {snippet}"));
        return Err(if is_context_length_error(status, &snippet) {
            EmbedCallError::ContextLength(err)
        } else {
            EmbedCallError::Other(err)
        });
    }
    let val: Value = serde_json::from_str(&text).map_err(|e| EmbedCallError::Other(e.into()))?;
    let data = val.get("data").and_then(Value::as_array).ok_or_else(|| {
        EmbedCallError::Other(KeystaveError::InvalidInput(
            "Embedding API response missing `data` array".to_string(),
        ))
    })?;
    if data.len() != texts.len() {
        return Err(EmbedCallError::Other(KeystaveError::InvalidInput(format!(
            "Embedding API count mismatch: sent {}, received {}",
            texts.len(),
            data.len()
        ))));
    }

    // Strict bijection check on `data[].index` (reject duplicates, negative, or out-of-range indices).
    let mut ordered: Vec<Option<Vec<f32>>> = vec![None; texts.len()];
    for (fallback_idx, item) in data.iter().enumerate() {
        let idx = match item.get("index") {
            None => fallback_idx,
            Some(v) => {
                let raw = v.as_u64().ok_or_else(|| {
                    EmbedCallError::Other(KeystaveError::InvalidInput(
                        "Embedding API item has invalid non-integer `index`".to_string(),
                    ))
                })?;
                usize::try_from(raw).map_err(|_| {
                    EmbedCallError::Other(KeystaveError::InvalidInput(
                        "Embedding API item `index` out of range".into(),
                    ))
                })?
            }
        };
        if idx >= texts.len() {
            return Err(EmbedCallError::Other(KeystaveError::InvalidInput(format!(
                "Embedding API item index {idx} out of bounds for batch of {}",
                texts.len()
            ))));
        }
        if ordered[idx].is_some() {
            return Err(EmbedCallError::Other(KeystaveError::InvalidInput(format!(
                "Embedding API returned duplicate index {idx}"
            ))));
        }
        let emb_arr = item
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                EmbedCallError::Other(KeystaveError::InvalidInput(
                    "Embedding API item missing `embedding` array".to_string(),
                ))
            })?;
        ordered[idx] = Some(parse_f32_array(emb_arr).map_err(EmbedCallError::Other)?);
    }

    ordered
        .into_iter()
        .enumerate()
        .map(|(idx, slot)| {
            slot.ok_or_else(|| {
                EmbedCallError::Other(KeystaveError::InvalidInput(format!(
                    "Embedding API response missing index {idx}"
                )))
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
    fn cross_process_changes_invalidate_a_pending_graph_batch() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        let home = temp.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let configure = |enabled, provider| {
            std::fs::write(
                home.join("plugins.json"),
                json!({
                    "enabled_map": {"ext.semantic-recall": enabled},
                    "settings": {"ext.semantic-recall": {"provider": provider}}
                })
                .to_string(),
            )
            .unwrap();
        };
        configure(true, "builtin");
        let local = EmbeddingClient::for_project(&root, &home, None)
            .unwrap()
            .unwrap();
        assert!(local.settings_current());
        configure(true, "ollama");
        assert!(!local.settings_current());
        let service = EmbeddingClient::for_project(&root, &home, None)
            .unwrap()
            .unwrap();
        configure(false, "ollama");
        assert!(!service.settings_current());
        configure(true, "builtin");
        assert!(!service.settings_current());
    }

    #[test]
    fn adaptive_windows_keep_original_order_prefix_and_cross_request_dimensions() {
        let long = ["甲".repeat(1_800), "乙".repeat(1_800)];
        let inputs = (0..32)
            .map(|i| EmbedInput {
                purpose: if i % 2 == 0 {
                    embedding::Purpose::Query
                } else {
                    embedding::Purpose::Passage
                },
                prefix: if i % 2 == 0 { "query: " } else { "passage: " },
                body: &long[i % 2],
            })
            .collect::<Vec<_>>();
        let mut limits = BatchLimits::default();
        let mut requests = 0;
        for expected in [7, 12] {
            let vectors = limits
                .embed(&inputs, |pieces| {
                    requests += 1;
                    assert!(pieces.len() <= EMBED_BATCH_SIZE);
                    if pieces.iter().any(|s| s.chars().count() > 600) {
                        return Err(EmbedCallError::ContextLength(KeystaveError::InvalidInput(
                            "exceeds maximum context length".into(),
                        )));
                    }
                    Ok(pieces
                        .iter()
                        .map(|s| {
                            if s.starts_with("query: 甲") {
                                vec![1., 0.]
                            } else {
                                assert!(s.starts_with("passage: 乙"));
                                vec![0., 1.]
                            }
                        })
                        .collect())
                })
                .unwrap();
            assert_eq!(requests, expected);
            assert_eq!(
                vectors,
                [vec![1., 0.], vec![0., 1.]]
                    .into_iter()
                    .cycle()
                    .take(32)
                    .collect::<Vec<_>>()
            );
        }
        let err = limits
            .embed(&inputs[..1], |pieces| Ok(vec![vec![1.]; pieces.len()]))
            .unwrap_err();
        assert!(err
            .to_string()
            .contains("Inconsistent embedding dimensions"));
    }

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
