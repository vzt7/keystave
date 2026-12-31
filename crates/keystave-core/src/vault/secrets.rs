//! Host-local secret storage for BYOK API keys and the loopback MCP HTTP bearer token.
//!
//! Secrets are physically separated from `config.toml` so configuration files stay shareable and
//! never carry plaintext credentials. On desktop platforms, secrets are encrypted at rest inside
//! `~/.keystave/secrets.enc` using AES-256-GCM with an OS-protected 256-bit master key:
//! - macOS: single master key item in the Login Keychain (`security-framework`);
//! - Windows: per-envelope 256-bit key wrapped via Win32 DPAPI (`CryptProtectData`);
//! - Linux: single master key item in Secret Service (`secret-tool` over D-Bus) when a desktop
//!   keyring session is active.
//!
//! When an OS keyring is unavailable (headless Linux, containers, SSH, non-interactive runners) or
//! when operating inside an ephemeral test temp directory on Unix, the store falls back explicitly
//! to an owner-only `0600` `~/.keystave/secrets.toml` unless `KEYSTAVE_SECRET_STORE=os_keyring` is
//! forced or an encrypted `secrets.enc` already exists (anti-downgrade guard).

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use crate::error::{KeystaveError, Result};

use super::config::VaultConfigFile;
use super::paths::{ensure_private_dir, write_private_file_atomic};
use super::Vault;

pub const ENCRYPTED_SECRETS_FILE: &str = "secrets.enc";
pub const FALLBACK_SECRETS_FILE: &str = "secrets.toml";

const SECRETS_ENVELOPE_VERSION: u32 = 1;
const SECRETS_CIPHER: &str = "aes-256-gcm";
const FALLBACK_SECRETS_SCHEMA: u32 = 1;
#[cfg(any(target_os = "macos", target_os = "linux"))]
const KEYCHAIN_SERVICE: &str = "app.keystave.secrets";
const ENV_SECRET_STORE: &str = "KEYSTAVE_SECRET_STORE";

/// Active storage backend for host-confined secrets (`~/.keystave/secrets.enc` or fallback
/// `~/.keystave/secrets.toml`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretStorageBackend {
    MacosKeychain,
    WindowsDpapi,
    LinuxSecretService,
    File0600,
}

impl SecretStorageBackend {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MacosKeychain => "macos_keychain",
            Self::WindowsDpapi => "windows_dpapi",
            Self::LinuxSecretService => "linux_secret_service",
            Self::File0600 => "file_0600",
        }
    }

    pub const fn is_encrypted(self) -> bool {
        !matches!(self, Self::File0600)
    }

    pub const fn store_file(self) -> &'static str {
        if self.is_encrypted() {
            ENCRYPTED_SECRETS_FILE
        } else {
            FALLBACK_SECRETS_FILE
        }
    }
}

/// Non-secret diagnostic snapshot describing how secrets are stored for a Keystave home directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretStorageStatus {
    pub backend: SecretStorageBackend,
    pub encrypted: bool,
    pub store_file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    /// Populated when an existing secret store could not be unlocked or parsed (e.g. locked OS
    /// keyring or corrupted `secrets.enc`), so the UI can warn without silently overwriting keys.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Result of migrating legacy plaintext secrets out of `config.toml`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretMigrationOutcome {
    pub migrated: bool,
    pub backend: SecretStorageBackend,
}

/// All host-confined secrets for a Keystave home directory.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SecretBundle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub global_api_key: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub project_api_keys: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_http_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding_api_key: Option<String>,
    /// Canonical `"scheme://host:port"` origin that `embedding_api_key` was explicitly saved for.
    /// Prevents accidentally sending a saved OpenAI key to a newly edited/different endpoint origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding_api_key_origin: Option<String>,
}

impl fmt::Debug for SecretBundle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretBundle")
            .field("global_api_key_set", &self.global_api_key.is_some())
            .field("project_api_keys_count", &self.project_api_keys.len())
            .field("mcp_http_token_set", &self.mcp_http_token.is_some())
            .field("embedding_api_key_set", &self.embedding_api_key.is_some())
            .finish()
    }
}

impl Drop for SecretBundle {
    fn drop(&mut self) {
        if let Some(ref mut k) = self.global_api_key {
            k.zeroize();
        }
        if let Some(ref mut t) = self.mcp_http_token {
            t.zeroize();
        }
        if let Some(ref mut k) = self.embedding_api_key {
            k.zeroize();
        }
        for v in self.project_api_keys.values_mut() {
            v.zeroize();
        }
    }
}

impl SecretBundle {
    pub fn is_empty(&self) -> bool {
        self.global_api_key.is_none()
            && self.project_api_keys.is_empty()
            && self.mcp_http_token.is_none()
            && self.embedding_api_key.is_none()
            && self.embedding_api_key_origin.is_none()
    }

    pub fn set_global_api_key(&mut self, api_key: &str) {
        let trimmed = api_key.trim();
        if trimmed.is_empty() {
            self.global_api_key = None;
        } else {
            self.global_api_key = Some(trimmed.to_string());
        }
    }

    pub fn set_project_api_key(&mut self, project_id: &str, api_key: &str) {
        let pid = project_id.trim();
        if pid.is_empty() {
            return;
        }
        let trimmed = api_key.trim();
        if trimmed.is_empty() {
            self.project_api_keys.remove(pid);
        } else {
            self.project_api_keys
                .insert(pid.to_string(), trimmed.to_string());
        }
    }

    pub fn set_mcp_http_token(&mut self, token: &str) {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            self.mcp_http_token = None;
        } else {
            self.mcp_http_token = Some(trimmed.to_string());
        }
    }

    pub fn set_embedding_api_key_with_origin(&mut self, api_key: &str, origin: Option<&str>) {
        let trimmed = api_key.trim();
        if trimmed.is_empty() {
            self.embedding_api_key = None;
            self.embedding_api_key_origin = None;
        } else {
            self.embedding_api_key = Some(trimmed.to_string());
            self.embedding_api_key_origin = origin
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EncryptedSecretsEnvelope {
    version: u32,
    backend: SecretStorageBackend,
    cipher: String,
    key_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wrapped_key: Option<String>,
    nonce: String,
    ciphertext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct FallbackSecretsFile {
    #[serde(default = "default_fallback_schema")]
    schema: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    global_api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mcp_http_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    embedding_api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    embedding_api_key_origin: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    project_api_keys: BTreeMap<String, String>,
}

fn default_fallback_schema() -> u32 {
    FALLBACK_SECRETS_SCHEMA
}

impl From<&SecretBundle> for FallbackSecretsFile {
    fn from(b: &SecretBundle) -> Self {
        Self {
            schema: FALLBACK_SECRETS_SCHEMA,
            global_api_key: b.global_api_key.clone(),
            mcp_http_token: b.mcp_http_token.clone(),
            embedding_api_key: b.embedding_api_key.clone(),
            embedding_api_key_origin: b.embedding_api_key_origin.clone(),
            project_api_keys: b.project_api_keys.clone(),
        }
    }
}

impl From<FallbackSecretsFile> for SecretBundle {
    fn from(f: FallbackSecretsFile) -> Self {
        let clean_opt = |v: Option<String>| {
            v.and_then(|s| {
                let t = s.trim();
                (!t.is_empty()).then(|| t.to_string())
            })
        };
        let project_api_keys = f
            .project_api_keys
            .into_iter()
            .filter_map(|(k, v)| {
                let tk = k.trim();
                let tv = v.trim();
                (!tk.is_empty() && !tv.is_empty()).then(|| (tk.to_string(), tv.to_string()))
            })
            .collect();
        let embedding_api_key = clean_opt(f.embedding_api_key);
        let embedding_api_key_origin = if embedding_api_key.is_some() {
            clean_opt(f.embedding_api_key_origin)
        } else {
            None
        };
        Self {
            global_api_key: clean_opt(f.global_api_key),
            project_api_keys,
            mcp_http_token: clean_opt(f.mcp_http_token),
            embedding_api_key,
            embedding_api_key_origin,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SecretStorePolicy {
    Auto,
    OsKeyring,
    File0600,
    EphemeralEncrypted,
}

impl SecretStorePolicy {
    fn from_env() -> Self {
        match std::env::var(ENV_SECRET_STORE)
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("os_keyring" | "keychain" | "encrypted") => Self::OsKeyring,
            Some("file" | "file_0600" | "plaintext") => Self::File0600,
            Some("ephemeral" | "memory") => Self::EphemeralEncrypted,
            _ => Self::Auto,
        }
    }
}

#[derive(Debug)]
pub(crate) enum MasterKeyError {
    Unavailable(String),
    NotFound(String),
    Failed(String),
}

impl MasterKeyError {
    fn into_keystave_error(self) -> KeystaveError {
        match self {
            Self::Unavailable(m) | Self::NotFound(m) | Self::Failed(m) => {
                KeystaveError::SecretStore(m)
            }
        }
    }
}

type MasterKeyBytes = Zeroizing<[u8; 32]>;
type AcquiredMasterKey = (MasterKeyBytes, Option<Vec<u8>>);
type MasterKeyResult<T> = std::result::Result<T, MasterKeyError>;

pub(crate) trait MasterKeyProvider: Send + Sync {
    fn backend(&self) -> SecretStorageBackend;
    fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey>;
    fn resolve_key_for_read(
        &self,
        key_id: &str,
        wrapped_key: Option<&[u8]>,
    ) -> MasterKeyResult<MasterKeyBytes>;
    /// Drops any process-cached master key for `key_id` so a subsequent read retries the backing
    /// OS keyring (returns `true` if a cached entry was evicted).
    fn invalidate_cached_key(&self, _key_id: &str) -> bool {
        false
    }
}

/// Validates an environment variable name referenced by `[router] api_key_env`.
/// Empty strings are accepted (clears the env var reference). Non-empty names must match
/// `[A-Za-z_][A-Za-z0-9_]{0,127}` so raw API keys like `sk-...` are never mistaken for env names.
pub fn validate_api_key_env_name(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > 128 {
        return Err(KeystaveError::InvalidInput(
            "api_key_env must be at most 128 characters".to_string(),
        ));
    }
    let bytes = trimmed.as_bytes();
    let valid_first = bytes[0].is_ascii_alphabetic() || bytes[0] == b'_';
    let valid_rest = bytes[1..]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_');
    if !valid_first || !valid_rest {
        // Never echo the rejected input verbatim: users occasionally paste raw `sk-...` keys here.
        return Err(KeystaveError::InvalidInput(
            "invalid api_key_env: expected an environment variable name such as OPENAI_API_KEY (do not paste a raw API key)"
                .to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

// ── Process-wide caches ──────────────────────────────────────────────────────

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn master_key_cache() -> &'static Mutex<HashMap<String, MasterKeyBytes>> {
    static CACHE: OnceLock<Mutex<HashMap<String, MasterKeyBytes>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fallback_reason_cache() -> &'static Mutex<HashMap<PathBuf, String>> {
    static REASONS: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    REASONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn last_error_cache() -> &'static Mutex<HashMap<PathBuf, String>> {
    static ERRORS: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    ERRORS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Tracks directories where an OS keyring / secret-store read recently failed (e.g. user clicked
/// "Deny" on macOS Keychain or keyring is locked) so background `snapshot_state()` polls never
/// trigger repeated OS authorization dialogs. Explicit user actions (`try_read_*`, writes) bypass
/// this cache and retry the OS keyring directly.
fn passive_block_cache() -> &'static Mutex<HashMap<PathBuf, String>> {
    static BLOCKED: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    BLOCKED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn secret_store_io_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn record_fallback_reason(ks_dir: &Path, reason: String) {
    if let Ok(mut map) = fallback_reason_cache().lock() {
        map.insert(canonical_or_logical_path(ks_dir), reason);
    }
}

fn clear_fallback_reason(ks_dir: &Path) {
    if let Ok(mut map) = fallback_reason_cache().lock() {
        map.remove(&canonical_or_logical_path(ks_dir));
    }
}

fn read_fallback_reason(ks_dir: &Path) -> Option<String> {
    fallback_reason_cache()
        .lock()
        .ok()
        .and_then(|map| map.get(&canonical_or_logical_path(ks_dir)).cloned())
}

fn record_last_error(ks_dir: &Path, err: &KeystaveError) {
    let key = canonical_or_logical_path(ks_dir);
    let msg = err.to_string();
    if let Ok(mut map) = last_error_cache().lock() {
        map.insert(key.clone(), msg.clone());
    }
    if let Ok(mut blocked) = passive_block_cache().lock() {
        blocked.insert(key, msg);
    }
}

fn clear_last_error(ks_dir: &Path) {
    let key = canonical_or_logical_path(ks_dir);
    if let Ok(mut map) = last_error_cache().lock() {
        map.remove(&key);
    }
    if let Ok(mut blocked) = passive_block_cache().lock() {
        blocked.remove(&key);
    }
}

fn read_passive_block(ks_dir: &Path) -> Option<String> {
    passive_block_cache()
        .lock()
        .ok()
        .and_then(|map| map.get(&canonical_or_logical_path(ks_dir)).cloned())
}

fn read_last_error(ks_dir: &Path) -> Option<String> {
    last_error_cache()
        .lock()
        .ok()
        .and_then(|map| map.get(&canonical_or_logical_path(ks_dir)).cloned())
}

fn canonical_or_logical_path(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    let mut missing = Vec::new();
    let mut cur = path;
    loop {
        if let Ok(canon) = fs::canonicalize(cur) {
            let mut out = canon;
            for comp in missing.into_iter().rev() {
                out.push(comp);
            }
            return out;
        }
        if let Some(name) = cur.file_name() {
            missing.push(name.to_os_string());
        }
        match cur.parent() {
            Some(parent) if !parent.as_os_str().is_empty() && parent != cur => cur = parent,
            _ => return path.to_path_buf(),
        }
    }
}

pub(crate) fn compute_key_id(ks_dir: &Path) -> String {
    let norm = canonical_or_logical_path(ks_dir)
        .to_string_lossy()
        .replace('\\', "/");
    let hash = blake3::hash(norm.as_bytes()).to_hex();
    hash[..16].to_string()
}

fn generate_random_key() -> std::result::Result<Zeroizing<[u8; 32]>, MasterKeyError> {
    let rng = SystemRandom::new();
    let mut raw = Zeroizing::new([0u8; 32]);
    rng.fill(&mut *raw)
        .map_err(|_| MasterKeyError::Failed("CSPRNG failure generating master key".to_string()))?;
    Ok(raw)
}

fn aad_bytes(backend: SecretStorageBackend, key_id: &str) -> Vec<u8> {
    format!("keystave.secrets.v1:{}:{key_id}", backend.as_str()).into_bytes()
}

// ── AES-256-GCM Envelope Seal / Open ─────────────────────────────────────────

fn seal_bundle(
    bundle: &SecretBundle,
    backend: SecretStorageBackend,
    key_id: &str,
    master_key: &[u8; 32],
    wrapped_key: Option<&[u8]>,
) -> Result<EncryptedSecretsEnvelope> {
    let mut plaintext = Zeroizing::new(serde_json::to_vec(bundle)?);
    let rng = SystemRandom::new();
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| KeystaveError::SecretStore("CSPRNG failure generating nonce".to_string()))?;

    let unbound = UnboundKey::new(&AES_256_GCM, master_key)
        .map_err(|_| KeystaveError::SecretStore("failed to initialize AES-256-GCM key".into()))?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad = Aad::from(aad_bytes(backend, key_id));

    key.seal_in_place_append_tag(nonce, aad, &mut *plaintext)
        .map_err(|_| KeystaveError::SecretStore("AES-256-GCM encryption failed".into()))?;

    Ok(EncryptedSecretsEnvelope {
        version: SECRETS_ENVELOPE_VERSION,
        backend,
        cipher: SECRETS_CIPHER.to_string(),
        key_id: key_id.to_string(),
        wrapped_key: wrapped_key.map(|w| BASE64.encode(w)),
        nonce: BASE64.encode(nonce_bytes),
        ciphertext: BASE64.encode(&*plaintext),
    })
}

fn open_bundle(envelope: &EncryptedSecretsEnvelope, master_key: &[u8; 32]) -> Result<SecretBundle> {
    if envelope.version != SECRETS_ENVELOPE_VERSION {
        return Err(KeystaveError::SecretStore(format!(
            "unsupported secrets envelope version {}",
            envelope.version
        )));
    }
    if envelope.cipher != SECRETS_CIPHER {
        return Err(KeystaveError::SecretStore(format!(
            "unsupported secrets cipher '{}'",
            envelope.cipher
        )));
    }
    let nonce_vec = BASE64
        .decode(envelope.nonce.trim())
        .map_err(|e| KeystaveError::SecretStore(format!("invalid secrets nonce base64: {e}")))?;
    let nonce_bytes: [u8; NONCE_LEN] = nonce_vec.try_into().map_err(|_| {
        KeystaveError::SecretStore("invalid secrets nonce length (expected 12 bytes)".into())
    })?;
    let mut buf = Zeroizing::new(
        BASE64
            .decode(envelope.ciphertext.trim())
            .map_err(|e| KeystaveError::SecretStore(format!("invalid ciphertext base64: {e}")))?,
    );

    let unbound = UnboundKey::new(&AES_256_GCM, master_key)
        .map_err(|_| KeystaveError::SecretStore("failed to initialize AES-256-GCM key".into()))?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad = Aad::from(aad_bytes(envelope.backend, &envelope.key_id));

    let plaintext = key.open_in_place(nonce, aad, &mut buf).map_err(|_| {
        KeystaveError::SecretStore(
            "failed to decrypt secrets.enc (authentication tag mismatch or wrong master key)"
                .into(),
        )
    })?;
    let parsed: SecretBundle = serde_json::from_slice(plaintext).map_err(|e| {
        KeystaveError::SecretStore(format!("failed to parse decrypted secrets payload: {e}"))
    })?;
    Ok(parsed)
}

// ── OS Master Key Providers ──────────────────────────────────────────────────

#[cfg(target_os = "macos")]
struct MacosKeychainProvider;

#[cfg(target_os = "macos")]
impl MacosKeychainProvider {
    const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
    const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;

    fn account_for(key_id: &str) -> String {
        format!("master-key:{key_id}")
    }

    fn decode_key_bytes(raw: &[u8]) -> std::result::Result<Zeroizing<[u8; 32]>, MasterKeyError> {
        let s = std::str::from_utf8(raw)
            .map_err(|_| MasterKeyError::Failed("macOS Keychain entry is not valid UTF-8".into()))?
            .trim();
        let decoded = Zeroizing::new(BASE64.decode(s).map_err(|e| {
            MasterKeyError::Failed(format!("macOS Keychain entry is not valid base64: {e}"))
        })?);
        if decoded.len() != 32 {
            return Err(MasterKeyError::Failed(format!(
                "macOS Keychain master key has invalid length {}",
                decoded.len()
            )));
        }
        let mut arr = Zeroizing::new([0u8; 32]);
        arr.copy_from_slice(&decoded);
        Ok(arr)
    }

    fn read_from_keychain(
        key_id: &str,
    ) -> std::result::Result<Option<Zeroizing<[u8; 32]>>, MasterKeyError> {
        if let Ok(cache) = master_key_cache().lock() {
            if let Some(hit) = cache.get(key_id) {
                return Ok(Some(hit.clone()));
            }
        }
        let account = Self::account_for(key_id);
        let opts = security_framework::passwords::PasswordOptions::new_generic_password(
            KEYCHAIN_SERVICE,
            &account,
        );
        match security_framework::passwords::generic_password(opts) {
            Ok(mut bytes) => {
                let decoded = Self::decode_key_bytes(&bytes);
                bytes.zeroize();
                let key = decoded?;
                if let Ok(mut cache) = master_key_cache().lock() {
                    cache.insert(key_id.to_string(), key.clone());
                }
                Ok(Some(key))
            }
            Err(err) if err.code() == Self::ERR_SEC_ITEM_NOT_FOUND => Ok(None),
            Err(err) if err.code() == Self::ERR_SEC_INTERACTION_NOT_ALLOWED => {
                Err(MasterKeyError::Unavailable(format!(
                    "macOS Keychain is locked or non-interactive (OSStatus {})",
                    err.code()
                )))
            }
            Err(err) => Err(MasterKeyError::Unavailable(format!(
                "macOS Keychain access failed (OSStatus {}): {}",
                err.code(),
                err.message().unwrap_or_else(|| "unknown error".into())
            ))),
        }
    }
}

#[cfg(target_os = "macos")]
impl MasterKeyProvider for MacosKeychainProvider {
    fn backend(&self) -> SecretStorageBackend {
        SecretStorageBackend::MacosKeychain
    }

    fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
        if let Some(existing) = Self::read_from_keychain(key_id)? {
            return Ok((existing, None));
        }
        let fresh = generate_random_key()?;
        let encoded = Zeroizing::new(BASE64.encode(*fresh));
        let account = Self::account_for(key_id);
        security_framework::passwords::set_generic_password(
            KEYCHAIN_SERVICE,
            &account,
            encoded.as_bytes(),
        )
        .map_err(|err| {
            MasterKeyError::Unavailable(format!(
                "failed to store master key in macOS Keychain (OSStatus {}): {}",
                err.code(),
                err.message().unwrap_or_else(|| "unknown error".into())
            ))
        })?;
        if let Ok(mut cache) = master_key_cache().lock() {
            cache.insert(key_id.to_string(), fresh.clone());
        }
        Ok((fresh, None))
    }

    fn resolve_key_for_read(
        &self,
        key_id: &str,
        _wrapped_key: Option<&[u8]>,
    ) -> MasterKeyResult<MasterKeyBytes> {
        match Self::read_from_keychain(key_id)? {
            Some(key) => Ok(key),
            None => Err(MasterKeyError::NotFound(format!(
                "macOS Keychain master key 'master-key:{key_id}' not found"
            ))),
        }
    }

    fn invalidate_cached_key(&self, key_id: &str) -> bool {
        master_key_cache()
            .lock()
            .ok()
            .and_then(|mut map| map.remove(key_id))
            .is_some()
    }
}

#[cfg(target_os = "windows")]
struct WindowsDpapiProvider;

#[cfg(target_os = "windows")]
impl WindowsDpapiProvider {
    fn entropy_for(key_id: &str) -> Vec<u8> {
        format!("keystave.secrets.v1:windows_dpapi:{key_id}").into_bytes()
    }

    fn dpapi_protect(
        plaintext: &[u8],
        entropy: &[u8],
    ) -> std::result::Result<Vec<u8>, MasterKeyError> {
        use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
        use windows_sys::Win32::Security::Cryptography::{
            CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        };

        let in_len = u32::try_from(plaintext.len())
            .map_err(|_| MasterKeyError::Failed("DPAPI plaintext exceeds u32 length".into()))?;
        let entropy_len = u32::try_from(entropy.len())
            .map_err(|_| MasterKeyError::Failed("DPAPI entropy exceeds u32 length".into()))?;
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: in_len,
            pbData: plaintext.as_ptr().cast_mut(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy_len,
            pbData: entropy.as_ptr().cast_mut(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let descr: Vec<u16> = "Keystave Master Key\0".encode_utf16().collect();
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                descr.as_ptr(),
                &entropy_blob,
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            return Err(MasterKeyError::Unavailable(format!(
                "Windows DPAPI CryptProtectData failed (error {code})"
            )));
        }
        let protected = if out_blob.pbData.is_null() || out_blob.cbData == 0 {
            Vec::new()
        } else {
            let slice =
                unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
            let copy = slice.to_vec();
            unsafe {
                LocalFree(out_blob.pbData.cast());
            }
            copy
        };
        if protected.is_empty() {
            return Err(MasterKeyError::Failed(
                "Windows DPAPI CryptProtectData returned empty buffer".into(),
            ));
        }
        Ok(protected)
    }

    fn dpapi_unprotect(
        ciphertext: &[u8],
        entropy: &[u8],
    ) -> std::result::Result<Zeroizing<Vec<u8>>, MasterKeyError> {
        use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
        use windows_sys::Win32::Security::Cryptography::{
            CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        };

        let in_len = u32::try_from(ciphertext.len())
            .map_err(|_| MasterKeyError::Failed("DPAPI ciphertext exceeds u32 length".into()))?;
        let entropy_len = u32::try_from(entropy.len())
            .map_err(|_| MasterKeyError::Failed("DPAPI entropy exceeds u32 length".into()))?;
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: in_len,
            pbData: ciphertext.as_ptr().cast_mut(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: entropy_len,
            pbData: entropy.as_ptr().cast_mut(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                std::ptr::null_mut(),
                &entropy_blob,
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            return Err(MasterKeyError::Failed(format!(
                "Windows DPAPI CryptUnprotectData failed (error {code})"
            )));
        }
        let out = if out_blob.pbData.is_null() || out_blob.cbData == 0 {
            Zeroizing::new(Vec::new())
        } else {
            let len = out_blob.cbData as usize;
            let copy = Zeroizing::new(
                unsafe { std::slice::from_raw_parts(out_blob.pbData, len) }.to_vec(),
            );
            unsafe {
                std::ptr::write_bytes(out_blob.pbData, 0, len);
                LocalFree(out_blob.pbData.cast());
            }
            copy
        };
        Ok(out)
    }
}

#[cfg(target_os = "windows")]
impl MasterKeyProvider for WindowsDpapiProvider {
    fn backend(&self) -> SecretStorageBackend {
        SecretStorageBackend::WindowsDpapi
    }

    fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
        let fresh = generate_random_key()?;
        let entropy = Self::entropy_for(key_id);
        let wrapped = Self::dpapi_protect(fresh.as_slice(), &entropy)?;
        Ok((fresh, Some(wrapped)))
    }

    fn resolve_key_for_read(
        &self,
        key_id: &str,
        wrapped_key: Option<&[u8]>,
    ) -> MasterKeyResult<MasterKeyBytes> {
        let wrapped = wrapped_key.ok_or_else(|| {
            MasterKeyError::Failed("secrets.enc is missing DPAPI wrapped_key".into())
        })?;
        let entropy = Self::entropy_for(key_id);
        let raw = Self::dpapi_unprotect(wrapped, &entropy)?;
        if raw.len() != 32 {
            return Err(MasterKeyError::Failed(format!(
                "unwrapped DPAPI master key has invalid length {}",
                raw.len()
            )));
        }
        let mut arr = Zeroizing::new([0u8; 32]);
        arr.copy_from_slice(&raw);
        Ok(arr)
    }
}

#[cfg(any(target_os = "linux", all(test, unix)))]
struct SecretToolOutput {
    status: std::process::ExitStatus,
    stdout: Zeroizing<Vec<u8>>,
    stderr: Vec<u8>,
}

#[cfg(any(target_os = "linux", all(test, unix)))]
fn wait_child_with_timeout(
    mut child: std::process::Child,
    timeout: std::time::Duration,
    action: &str,
) -> MasterKeyResult<SecretToolOutput> {
    use std::io::Read;
    let stdout_handle = child.stdout.take().map(|mut s| {
        std::thread::spawn(move || {
            let mut buf = Zeroizing::new(Vec::new());
            let _ = s.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|mut s| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = s.read_to_end(&mut buf);
            buf
        })
    });

    let deadline = std::time::Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(MasterKeyError::Unavailable(format!(
                        "secret-tool {action} timed out after {}ms (keyring may be locked)",
                        timeout.as_millis()
                    )));
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(MasterKeyError::Unavailable(format!(
                    "secret-tool {action} wait failed: {e}"
                )));
            }
        }
    };

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_else(|| Zeroizing::new(Vec::new()));
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    Ok(SecretToolOutput {
        status,
        stdout,
        stderr,
    })
}

#[cfg(target_os = "linux")]
struct LinuxSecretServiceProvider;

#[cfg(target_os = "linux")]
impl LinuxSecretServiceProvider {
    const SECRET_TOOL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

    fn account_for(key_id: &str) -> String {
        format!("master-key:{key_id}")
    }

    fn session_available() -> bool {
        let has_display = std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty())
            || std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
        if !has_display {
            return false;
        }
        let has_bus = std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some_and(|v| !v.is_empty())
            || std::env::var_os("XDG_RUNTIME_DIR")
                .map(|d| PathBuf::from(d).join("bus").exists())
                .unwrap_or(false);
        if !has_bus {
            return false;
        }
        find_executable_in_path("secret-tool")
    }

    fn lookup(key_id: &str) -> MasterKeyResult<Option<MasterKeyBytes>> {
        if let Ok(cache) = master_key_cache().lock() {
            if let Some(hit) = cache.get(key_id) {
                return Ok(Some(hit.clone()));
            }
        }
        if !Self::session_available() {
            return Err(MasterKeyError::Unavailable(
                "Linux Secret Service session (secret-tool + desktop D-Bus) is unavailable".into(),
            ));
        }
        let account = Self::account_for(key_id);
        let child = std::process::Command::new("secret-tool")
            .args([
                "lookup",
                "application",
                "keystave",
                "service",
                KEYCHAIN_SERVICE,
                "account",
                &account,
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| {
                MasterKeyError::Unavailable(format!("failed to launch secret-tool: {e}"))
            })?;

        let SecretToolOutput {
            status,
            stdout,
            stderr,
        } = wait_child_with_timeout(child, Self::SECRET_TOOL_TIMEOUT, "lookup")?;

        if status.success() {
            let text = Zeroizing::new(
                std::str::from_utf8(&stdout)
                    .map_err(|_| {
                        MasterKeyError::Failed("secret-tool returned non-UTF-8 output".into())
                    })?
                    .trim()
                    .to_string(),
            );
            let decoded = Zeroizing::new(BASE64.decode(text.as_str()).map_err(|e| {
                MasterKeyError::Failed(format!("secret-tool master key is not valid base64: {e}"))
            })?);
            if decoded.len() != 32 {
                return Err(MasterKeyError::Failed(format!(
                    "secret-tool master key has invalid length {}",
                    decoded.len()
                )));
            }
            let mut arr = Zeroizing::new([0u8; 32]);
            arr.copy_from_slice(&decoded);
            if let Ok(mut cache) = master_key_cache().lock() {
                cache.insert(key_id.to_string(), arr.clone());
            }
            Ok(Some(arr))
        } else if stdout.is_empty() && stderr.is_empty() {
            Ok(None)
        } else {
            let err_str = String::from_utf8_lossy(&stderr).trim().to_string();
            Err(MasterKeyError::Unavailable(format!(
                "secret-tool lookup failed: {err_str}"
            )))
        }
    }

    fn store(key_id: &str, key: &MasterKeyBytes) -> MasterKeyResult<()> {
        use std::io::Write;
        if !Self::session_available() {
            return Err(MasterKeyError::Unavailable(
                "Linux Secret Service session (secret-tool + desktop D-Bus) is unavailable".into(),
            ));
        }
        let account = Self::account_for(key_id);
        let mut child = std::process::Command::new("secret-tool")
            .args([
                "store",
                "--label",
                "Keystave Master Key",
                "application",
                "keystave",
                "service",
                KEYCHAIN_SERVICE,
                "account",
                &account,
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| {
                MasterKeyError::Unavailable(format!("failed to launch secret-tool: {e}"))
            })?;

        let encoded = Zeroizing::new(BASE64.encode(**key));
        if let Some(mut stdin) = child.stdin.take() {
            if let Err(e) = stdin.write_all(encoded.as_bytes()) {
                drop(stdin);
                let _ = child.kill();
                let _ = child.wait();
                return Err(MasterKeyError::Unavailable(format!(
                    "failed writing key to secret-tool: {e}"
                )));
            }
        }
        let SecretToolOutput { status, stderr, .. } =
            wait_child_with_timeout(child, Self::SECRET_TOOL_TIMEOUT, "store")?;
        if !status.success() {
            let err_str = String::from_utf8_lossy(&stderr).trim().to_string();
            return Err(MasterKeyError::Unavailable(format!(
                "secret-tool store failed: {err_str}"
            )));
        }
        if let Ok(mut cache) = master_key_cache().lock() {
            cache.insert(key_id.to_string(), key.clone());
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn find_executable_in_path(name: &str) -> bool {
    let Some(paths) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&paths).any(|dir| dir.join(name).is_file())
}

#[cfg(target_os = "linux")]
impl MasterKeyProvider for LinuxSecretServiceProvider {
    fn backend(&self) -> SecretStorageBackend {
        SecretStorageBackend::LinuxSecretService
    }

    fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
        if let Some(existing) = Self::lookup(key_id)? {
            return Ok((existing, None));
        }
        let fresh = generate_random_key()?;
        Self::store(key_id, &fresh)?;
        Ok((fresh, None))
    }

    fn resolve_key_for_read(
        &self,
        key_id: &str,
        _wrapped_key: Option<&[u8]>,
    ) -> MasterKeyResult<MasterKeyBytes> {
        match Self::lookup(key_id)? {
            Some(key) => Ok(key),
            None => Err(MasterKeyError::NotFound(format!(
                "Linux Secret Service master key 'master-key:{key_id}' not found"
            ))),
        }
    }

    fn invalidate_cached_key(&self, key_id: &str) -> bool {
        master_key_cache()
            .lock()
            .ok()
            .and_then(|mut map| map.remove(key_id))
            .is_some()
    }
}

/// Process-local in-memory master key provider (`KEYSTAVE_SECRET_STORE=ephemeral`), exercising the
/// full AES-256-GCM `secrets.enc` envelope format without touching the host OS keyring.
struct EphemeralEncryptedProvider;

impl EphemeralEncryptedProvider {
    fn store() -> &'static Mutex<HashMap<String, Zeroizing<[u8; 32]>>> {
        static STORE: OnceLock<Mutex<HashMap<String, Zeroizing<[u8; 32]>>>> = OnceLock::new();
        STORE.get_or_init(|| Mutex::new(HashMap::new()))
    }
}

impl MasterKeyProvider for EphemeralEncryptedProvider {
    fn backend(&self) -> SecretStorageBackend {
        native_encrypted_backend()
    }

    fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
        let mut map = Self::store().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(key_id) {
            return Ok((existing.clone(), None));
        }
        let fresh = generate_random_key()?;
        map.insert(key_id.to_string(), fresh.clone());
        Ok((fresh, None))
    }

    fn resolve_key_for_read(
        &self,
        key_id: &str,
        _wrapped_key: Option<&[u8]>,
    ) -> MasterKeyResult<MasterKeyBytes> {
        let map = Self::store().lock().unwrap_or_else(|e| e.into_inner());
        map.get(key_id)
            .cloned()
            .ok_or_else(|| MasterKeyError::NotFound(format!("ephemeral key '{key_id}' not found")))
    }
}

const fn native_encrypted_backend() -> SecretStorageBackend {
    #[cfg(target_os = "macos")]
    {
        SecretStorageBackend::MacosKeychain
    }
    #[cfg(target_os = "windows")]
    {
        SecretStorageBackend::WindowsDpapi
    }
    #[cfg(target_os = "linux")]
    {
        SecretStorageBackend::LinuxSecretService
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        SecretStorageBackend::File0600
    }
}

fn native_provider() -> Option<&'static dyn MasterKeyProvider> {
    #[cfg(target_os = "macos")]
    {
        static P: MacosKeychainProvider = MacosKeychainProvider;
        Some(&P)
    }
    #[cfg(target_os = "windows")]
    {
        static P: WindowsDpapiProvider = WindowsDpapiProvider;
        Some(&P)
    }
    #[cfg(target_os = "linux")]
    {
        static P: LinuxSecretServiceProvider = LinuxSecretServiceProvider;
        Some(&P)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

fn active_provider_for_policy(policy: SecretStorePolicy) -> Option<&'static dyn MasterKeyProvider> {
    match policy {
        SecretStorePolicy::EphemeralEncrypted => {
            static EPHEMERAL: EphemeralEncryptedProvider = EphemeralEncryptedProvider;
            Some(&EPHEMERAL)
        }
        SecretStorePolicy::File0600 => None,
        SecretStorePolicy::Auto | SecretStorePolicy::OsKeyring => native_provider(),
    }
}

/// On macOS/Linux, OS keyrings are persistent global databases; avoid polluting the user's real
/// login keyring when unit/integration tests store temporary vaults under `std::env::temp_dir()`.
/// Windows DPAPI wraps keys inline inside `secrets.enc` with zero global state, so it stays active.
fn should_skip_global_keyring_for_temp_dir(ks_dir: &Path, policy: SecretStorePolicy) -> bool {
    if policy != SecretStorePolicy::Auto {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        let _ = ks_dir;
        false
    }
    #[cfg(not(target_os = "windows"))]
    {
        crate::projects::is_ephemeral_temp_path(ks_dir)
    }
}

// ── File Path Helpers ────────────────────────────────────────────────────────

pub(crate) fn encrypted_secrets_path(ks_dir: &Path) -> PathBuf {
    ks_dir.join(ENCRYPTED_SECRETS_FILE)
}

pub(crate) fn fallback_secrets_path(ks_dir: &Path) -> PathBuf {
    ks_dir.join(FALLBACK_SECRETS_FILE)
}

pub(crate) fn secret_store_exists_in_ks_dir(ks_dir: &Path) -> bool {
    encrypted_secrets_path(ks_dir).is_file() || fallback_secrets_path(ks_dir).is_file()
}

pub(crate) fn secret_store_path_in_ks_dir(ks_dir: &Path) -> PathBuf {
    let enc = encrypted_secrets_path(ks_dir);
    if enc.is_file() {
        return enc;
    }
    let fb = fallback_secrets_path(ks_dir);
    if fb.is_file() {
        return fb;
    }
    let status = secret_storage_status_in_ks_dir(ks_dir);
    ks_dir.join(status.store_file)
}

/// Returns a non-secret status summary of how credentials are stored (or will be stored on first
/// write) for `ks_dir`. Safe to call inside `snapshot_state()` without invoking blocking OS dialogs.
pub(crate) fn secret_storage_status_in_ks_dir(ks_dir: &Path) -> SecretStorageStatus {
    let error = read_last_error(ks_dir);
    let enc_path = encrypted_secrets_path(ks_dir);
    if enc_path.is_file() {
        let parsed_env = fs::read_to_string(&enc_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<EncryptedSecretsEnvelope>(&raw).ok());
        let backend = parsed_env
            .as_ref()
            .map(|env| env.backend)
            .unwrap_or_else(native_encrypted_backend);
        let env_error = error.or_else(|| {
            parsed_env
                .is_none()
                .then(|| "secrets.enc could not be parsed".to_string())
        });
        return SecretStorageStatus {
            backend,
            encrypted: backend.is_encrypted(),
            store_file: ENCRYPTED_SECRETS_FILE.to_string(),
            fallback_reason: None,
            error: env_error,
        };
    }

    let fb_path = fallback_secrets_path(ks_dir);
    if fb_path.is_file() {
        let reason = read_fallback_reason(ks_dir).or_else(|| {
            let policy = SecretStorePolicy::from_env();
            if policy == SecretStorePolicy::File0600 {
                Some("KEYSTAVE_SECRET_STORE=file".to_string())
            } else if should_skip_global_keyring_for_temp_dir(ks_dir, policy) {
                Some("ephemeral temp directory".to_string())
            } else {
                Some("OS keyring unavailable; using owner-only 0600 credentials file".to_string())
            }
        });
        return SecretStorageStatus {
            backend: SecretStorageBackend::File0600,
            encrypted: false,
            store_file: FALLBACK_SECRETS_FILE.to_string(),
            fallback_reason: reason,
            error,
        };
    }

    // No secret store file exists yet: report what will be used on first secret write.
    let policy = SecretStorePolicy::from_env();
    match policy {
        SecretStorePolicy::File0600 => SecretStorageStatus {
            backend: SecretStorageBackend::File0600,
            encrypted: false,
            store_file: FALLBACK_SECRETS_FILE.to_string(),
            fallback_reason: Some("KEYSTAVE_SECRET_STORE=file".to_string()),
            error,
        },
        SecretStorePolicy::EphemeralEncrypted | SecretStorePolicy::OsKeyring => {
            let backend = native_encrypted_backend();
            SecretStorageStatus {
                backend,
                encrypted: backend.is_encrypted(),
                store_file: backend.store_file().to_string(),
                fallback_reason: None,
                error,
            }
        }
        SecretStorePolicy::Auto => {
            if should_skip_global_keyring_for_temp_dir(ks_dir, policy) {
                return SecretStorageStatus {
                    backend: SecretStorageBackend::File0600,
                    encrypted: false,
                    store_file: FALLBACK_SECRETS_FILE.to_string(),
                    fallback_reason: Some("ephemeral temp directory".to_string()),
                    error,
                };
            }
            if let Some(reason) = read_fallback_reason(ks_dir) {
                return SecretStorageStatus {
                    backend: SecretStorageBackend::File0600,
                    encrypted: false,
                    store_file: FALLBACK_SECRETS_FILE.to_string(),
                    fallback_reason: Some(reason),
                    error,
                };
            }
            #[cfg(target_os = "linux")]
            {
                if !LinuxSecretServiceProvider::session_available() {
                    return SecretStorageStatus {
                        backend: SecretStorageBackend::File0600,
                        encrypted: false,
                        store_file: FALLBACK_SECRETS_FILE.to_string(),
                        fallback_reason: Some(
                            "Linux Secret Service unavailable; using owner-only 0600 credentials file"
                                .to_string(),
                        ),
                        error,
                    };
                }
            }
            let backend = native_encrypted_backend();
            SecretStorageStatus {
                backend,
                encrypted: backend.is_encrypted(),
                store_file: backend.store_file().to_string(),
                fallback_reason: None,
                error,
            }
        }
    }
}

// ── Core Read / Write / Migration ────────────────────────────────────────────

fn read_fallback_file(path: &Path) -> Result<SecretBundle> {
    let raw = Zeroizing::new(fs::read_to_string(path)?);
    let parsed: FallbackSecretsFile = toml::from_str(&raw)?;
    Ok(SecretBundle::from(parsed))
}

fn write_fallback_file(ks_dir: &Path, bundle: &SecretBundle) -> Result<()> {
    ensure_private_dir(ks_dir)?;
    let file = FallbackSecretsFile::from(bundle);
    let body = Zeroizing::new(toml::to_string_pretty(&file)?);
    let content = Zeroizing::new(format!(
        "# Keystave local credentials fallback (owner-only 0600).\n\
         # Kept separate from config.toml.\n\
         {}",
        body.as_str()
    ));
    write_private_file_atomic(&fallback_secrets_path(ks_dir), content.as_bytes())?;
    clear_last_error(ks_dir);
    Ok(())
}

fn read_encrypted_file_with_provider(
    path: &Path,
    provider: &dyn MasterKeyProvider,
) -> Result<SecretBundle> {
    let raw = fs::read_to_string(path)?;
    let envelope: EncryptedSecretsEnvelope = serde_json::from_str(&raw)
        .map_err(|e| KeystaveError::SecretStore(format!("corrupted secrets.enc envelope: {e}")))?;
    if envelope.backend != provider.backend() {
        return Err(KeystaveError::SecretStore(format!(
            "secrets.enc was encrypted by '{}' and cannot be decrypted by '{}' on this host",
            envelope.backend.as_str(),
            provider.backend().as_str()
        )));
    }
    let wrapped_bytes = match envelope.wrapped_key.as_deref() {
        Some(b64) => Some(BASE64.decode(b64.trim()).map_err(|e| {
            KeystaveError::SecretStore(format!("invalid wrapped_key base64 in secrets.enc: {e}"))
        })?),
        None => None,
    };
    let master_key = provider
        .resolve_key_for_read(&envelope.key_id, wrapped_bytes.as_deref())
        .map_err(MasterKeyError::into_keystave_error)?;
    match open_bundle(&envelope, &master_key) {
        Ok(bundle) => Ok(bundle),
        Err(first_err) => {
            // If the master key was rotated externally while cached in-process, evict the stale
            // cached key and retry once against the OS keyring.
            if provider.invalidate_cached_key(&envelope.key_id) {
                let refreshed = provider
                    .resolve_key_for_read(&envelope.key_id, wrapped_bytes.as_deref())
                    .map_err(MasterKeyError::into_keystave_error)?;
                if *refreshed != *master_key {
                    return open_bundle(&envelope, &refreshed);
                }
            }
            Err(first_err)
        }
    }
}

fn commit_sealed_envelope(
    ks_dir: &Path,
    bundle: &SecretBundle,
    backend: SecretStorageBackend,
    key_id: &str,
    master_key: &[u8; 32],
    wrapped_key: Option<&[u8]>,
) -> Result<SecretStorageBackend> {
    let envelope = seal_bundle(bundle, backend, key_id, master_key, wrapped_key)?;
    // Verify decrypt round-trip in memory before committing to disk.
    let _ = open_bundle(&envelope, master_key)?;
    let serialized = serde_json::to_string_pretty(&envelope)?;
    write_private_file_atomic(
        &encrypted_secrets_path(ks_dir),
        format!("{serialized}\n").as_bytes(),
    )?;
    clear_fallback_reason(ks_dir);
    clear_last_error(ks_dir);
    // Clean up any legacy fallback secrets.toml once encrypted storage is safely committed.
    let fb = fallback_secrets_path(ks_dir);
    if fb.is_file() {
        let _ = fs::remove_file(&fb);
    }
    Ok(backend)
}

fn write_encrypted_file_with_provider(
    ks_dir: &Path,
    bundle: &SecretBundle,
    provider: &dyn MasterKeyProvider,
) -> Result<SecretStorageBackend> {
    ensure_private_dir(ks_dir)?;
    let key_id = compute_key_id(ks_dir);
    let (master_key, wrapped_key) = provider
        .acquire_key_for_write(&key_id)
        .map_err(MasterKeyError::into_keystave_error)?;
    commit_sealed_envelope(
        ks_dir,
        bundle,
        provider.backend(),
        &key_id,
        &master_key,
        wrapped_key.as_deref(),
    )
}

pub(crate) fn read_secret_bundle_in_ks_dir(ks_dir: &Path) -> Result<Option<SecretBundle>> {
    let policy = SecretStorePolicy::from_env();
    let provider = active_provider_for_policy(policy);
    read_secret_bundle_with_provider(ks_dir, policy, provider)
}

/// Passive secret-bundle read for background `snapshot_state()` polls: if an earlier OS keyring
/// read for `ks_dir` failed (e.g. locked keychain or denied permission), returns the cached error
/// immediately without re-prompting the user. Explicit operations use [`read_secret_bundle_in_ks_dir`].
pub(crate) fn read_secret_bundle_in_ks_dir_passive(ks_dir: &Path) -> Result<Option<SecretBundle>> {
    let policy = SecretStorePolicy::from_env();
    let provider = active_provider_for_policy(policy);
    read_secret_bundle_passive_with_provider(ks_dir, policy, provider)
}

fn read_secret_bundle_passive_with_provider(
    ks_dir: &Path,
    policy: SecretStorePolicy,
    provider: Option<&dyn MasterKeyProvider>,
) -> Result<Option<SecretBundle>> {
    if let Some(cached) = read_passive_block(ks_dir) {
        return Err(KeystaveError::SecretStore(cached));
    }
    read_secret_bundle_with_provider(ks_dir, policy, provider)
}

fn read_secret_bundle_with_provider(
    ks_dir: &Path,
    policy: SecretStorePolicy,
    provider: Option<&dyn MasterKeyProvider>,
) -> Result<Option<SecretBundle>> {
    let enc_path = encrypted_secrets_path(ks_dir);
    if enc_path.is_file() {
        if policy == SecretStorePolicy::File0600 && provider.is_none() {
            let err = KeystaveError::SecretStore(
                "secrets.enc exists, but KEYSTAVE_SECRET_STORE=file disables OS keyring access"
                    .into(),
            );
            record_last_error(ks_dir, &err);
            return Err(err);
        }
        let p: &dyn MasterKeyProvider = match provider {
            Some(p) => p,
            None => match native_provider() {
                Some(p) => p,
                None => {
                    let err = KeystaveError::SecretStore(
                        "secrets.enc exists but no OS keyring provider is available".into(),
                    );
                    record_last_error(ks_dir, &err);
                    return Err(err);
                }
            },
        };
        let res = read_encrypted_file_with_provider(&enc_path, p).map(Some);
        match &res {
            Ok(_) => clear_last_error(ks_dir),
            Err(err) => record_last_error(ks_dir, err),
        }
        return res;
    }
    let fb_path = fallback_secrets_path(ks_dir);
    if fb_path.is_file() {
        let res = read_fallback_file(&fb_path).map(Some);
        match &res {
            Ok(_) => clear_last_error(ks_dir),
            Err(err) => record_last_error(ks_dir, err),
        }
        return res;
    }
    clear_last_error(ks_dir);
    Ok(None)
}

fn write_secret_bundle_with_provider(
    ks_dir: &Path,
    bundle: &SecretBundle,
    policy: SecretStorePolicy,
    provider: Option<&dyn MasterKeyProvider>,
    allow_temp_dir_skip: bool,
) -> Result<SecretStorageBackend> {
    let enc_path = encrypted_secrets_path(ks_dir);
    let enc_exists = enc_path.is_file();

    // Anti-downgrade guard: once encrypted storage is active for this directory, never silently
    // downgrade to plaintext `secrets.toml` or bypass an explicit `file` policy.
    if enc_exists {
        if policy == SecretStorePolicy::File0600 && provider.is_none() {
            let err = KeystaveError::SecretStore(
                "refusing to downgrade existing secrets.enc to plaintext secrets.toml while KEYSTAVE_SECRET_STORE=file is set".into(),
            );
            record_last_error(ks_dir, &err);
            return Err(err);
        }
        let p: &dyn MasterKeyProvider = match provider {
            Some(p) => p,
            None => match native_provider() {
                Some(p) => p,
                None => {
                    let err = KeystaveError::SecretStore(
                        "refusing to downgrade existing secrets.enc to plaintext secrets.toml"
                            .into(),
                    );
                    record_last_error(ks_dir, &err);
                    return Err(err);
                }
            },
        };
        let res = write_encrypted_file_with_provider(ks_dir, bundle, p);
        if let Err(ref err) = res {
            record_last_error(ks_dir, err);
        }
        return res;
    }

    if policy == SecretStorePolicy::File0600
        || (allow_temp_dir_skip && should_skip_global_keyring_for_temp_dir(ks_dir, policy))
    {
        write_fallback_file(ks_dir, bundle)?;
        return Ok(SecretStorageBackend::File0600);
    }

    if let Some(p) = provider {
        ensure_private_dir(ks_dir)?;
        let key_id = compute_key_id(ks_dir);
        match p.acquire_key_for_write(&key_id) {
            Ok((master_key, wrapped_key)) => {
                let res = commit_sealed_envelope(
                    ks_dir,
                    bundle,
                    p.backend(),
                    &key_id,
                    &master_key,
                    wrapped_key.as_deref(),
                );
                if let Err(ref err) = res {
                    record_last_error(ks_dir, err);
                }
                return res;
            }
            Err(MasterKeyError::Unavailable(reason)) if policy == SecretStorePolicy::Auto => {
                record_fallback_reason(ks_dir, reason);
                write_fallback_file(ks_dir, bundle)?;
                return Ok(SecretStorageBackend::File0600);
            }
            Err(err) => {
                let ke = err.into_keystave_error();
                record_last_error(ks_dir, &ke);
                return Err(ke);
            }
        }
    }

    if policy == SecretStorePolicy::OsKeyring {
        let err = KeystaveError::SecretStore(
            "KEYSTAVE_SECRET_STORE=os_keyring requested, but no OS keyring provider is available"
                .into(),
        );
        record_last_error(ks_dir, &err);
        return Err(err);
    }

    write_fallback_file(ks_dir, bundle)?;
    Ok(SecretStorageBackend::File0600)
}

fn migrate_legacy_secrets_with_provider(
    ks_dir: &Path,
    policy: SecretStorePolicy,
    provider: Option<&dyn MasterKeyProvider>,
    allow_temp_dir_skip: bool,
) -> Result<SecretMigrationOutcome> {
    let config_path = ks_dir.join("config.toml");
    let raw = match fs::read_to_string(&config_path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SecretMigrationOutcome {
                migrated: false,
                backend: secret_storage_status_in_ks_dir(ks_dir).backend,
            });
        }
        Err(err) => return Err(err.into()),
    };
    let parsed: VaultConfigFile = toml::from_str(&raw)?;
    let has_legacy_global = !parsed.router.api_key.trim().is_empty();
    let has_legacy_projects = parsed
        .project_api_keys
        .iter()
        .any(|(k, v)| !k.trim().is_empty() && !v.trim().is_empty());
    let has_legacy_token = !parsed.mcp.http_token.trim().is_empty();

    if !has_legacy_global && !has_legacy_projects && !has_legacy_token {
        return Ok(SecretMigrationOutcome {
            migrated: false,
            backend: secret_storage_status_in_ks_dir(ks_dir).backend,
        });
    }

    Vault::check_config_write(ks_dir, &parsed)?;
    let mut bundle =
        read_secret_bundle_with_provider(ks_dir, policy, provider)?.unwrap_or_default();
    if bundle.global_api_key.is_none() && has_legacy_global {
        bundle.set_global_api_key(&parsed.router.api_key);
    }
    for (pid, key) in &parsed.project_api_keys {
        let pid_t = pid.trim();
        let key_t = key.trim();
        if !pid_t.is_empty() && !key_t.is_empty() && !bundle.project_api_keys.contains_key(pid_t) {
            bundle.set_project_api_key(pid_t, key_t);
        }
    }
    if bundle.mcp_http_token.is_none() && has_legacy_token {
        bundle.set_mcp_http_token(&parsed.mcp.http_token);
    }

    // 1. Commit secrets to the dedicated store FIRST.
    let backend =
        write_secret_bundle_with_provider(ks_dir, &bundle, policy, provider, allow_temp_dir_skip)?;
    // 2. Verify readability before scrubbing legacy plaintext from config.toml.
    let _ = read_secret_bundle_with_provider(ks_dir, policy, provider)?;
    // 3. Rewrite config.toml (secret fields carry `skip_serializing`, so plaintext is scrubbed).
    Vault::write_sanitized_config_file_in_ks_dir(ks_dir, &parsed)?;

    Ok(SecretMigrationOutcome {
        migrated: true,
        backend,
    })
}

pub(crate) fn migrate_legacy_secrets_in_ks_dir(ks_dir: &Path) -> Result<SecretMigrationOutcome> {
    let _guard = secret_store_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let policy = SecretStorePolicy::from_env();
    let provider = active_provider_for_policy(policy);
    migrate_legacy_secrets_with_provider(ks_dir, policy, provider, true)
}

pub(crate) fn update_secret_bundle_in_ks_dir(
    ks_dir: &Path,
    mutate: impl FnOnce(&mut SecretBundle),
) -> Result<SecretStorageBackend> {
    let _guard = secret_store_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let policy = SecretStorePolicy::from_env();
    let provider = active_provider_for_policy(policy);
    update_secret_bundle_with_provider(ks_dir, policy, provider, true, mutate)
}

fn update_secret_bundle_with_provider(
    ks_dir: &Path,
    policy: SecretStorePolicy,
    provider: Option<&dyn MasterKeyProvider>,
    allow_temp_dir_skip: bool,
    mutate: impl FnOnce(&mut SecretBundle),
) -> Result<SecretStorageBackend> {
    // Preserve & migrate any legacy plaintext secrets in config.toml (also refuses to bypass an
    // unparseable config.toml).
    migrate_legacy_secrets_with_provider(ks_dir, policy, provider, allow_temp_dir_skip)?;
    let mut bundle =
        read_secret_bundle_with_provider(ks_dir, policy, provider)?.unwrap_or_default();
    let before = bundle.clone();
    mutate(&mut bundle);
    // Avoid redundant re-encryption/writes when nothing changed and encrypted storage is already
    // on disk (or when no secrets exist at all yet). Still proceed when only `secrets.toml` exists
    // so a newly-available OS keyring can upgrade it to `secrets.enc`.
    if bundle == before {
        if encrypted_secrets_path(ks_dir).is_file() {
            return Ok(secret_storage_status_in_ks_dir(ks_dir).backend);
        }
        if bundle.is_empty() && !secret_store_exists_in_ks_dir(ks_dir) {
            return Ok(secret_storage_status_in_ks_dir(ks_dir).backend);
        }
    }
    write_secret_bundle_with_provider(ks_dir, &bundle, policy, provider, allow_temp_dir_skip)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockKeyringProvider {
        backend: SecretStorageBackend,
        keys: Mutex<HashMap<String, Zeroizing<[u8; 32]>>>,
        unavailable: bool,
    }

    impl MockKeyringProvider {
        fn new(backend: SecretStorageBackend) -> Self {
            Self {
                backend,
                keys: Mutex::new(HashMap::new()),
                unavailable: false,
            }
        }

        fn unavailable(backend: SecretStorageBackend) -> Self {
            Self {
                backend,
                keys: Mutex::new(HashMap::new()),
                unavailable: true,
            }
        }
    }

    impl MasterKeyProvider for MockKeyringProvider {
        fn backend(&self) -> SecretStorageBackend {
            self.backend
        }

        fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
            if self.unavailable {
                return Err(MasterKeyError::Unavailable("mock keyring locked".into()));
            }
            let mut map = self.keys.lock().unwrap();
            if let Some(k) = map.get(key_id) {
                return Ok((k.clone(), None));
            }
            let k = generate_random_key()?;
            map.insert(key_id.to_string(), k.clone());
            Ok((k, None))
        }

        fn resolve_key_for_read(
            &self,
            key_id: &str,
            _wrapped_key: Option<&[u8]>,
        ) -> MasterKeyResult<MasterKeyBytes> {
            if self.unavailable {
                return Err(MasterKeyError::Unavailable("mock keyring locked".into()));
            }
            self.keys
                .lock()
                .unwrap()
                .get(key_id)
                .cloned()
                .ok_or_else(|| MasterKeyError::NotFound("mock key missing".into()))
        }
    }

    /// Simulates Windows DPAPI inline key wrapping (random DEK XORed with a user-bound mock KEK).
    struct MockWrapProvider {
        kek: [u8; 32],
    }

    impl MockWrapProvider {
        fn new(seed: u8) -> Self {
            Self { kek: [seed; 32] }
        }
    }

    impl MasterKeyProvider for MockWrapProvider {
        fn backend(&self) -> SecretStorageBackend {
            SecretStorageBackend::WindowsDpapi
        }

        fn acquire_key_for_write(&self, _key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
            let dek = generate_random_key()?;
            let wrapped: Vec<u8> = dek
                .iter()
                .zip(self.kek.iter())
                .map(|(a, b)| a ^ b)
                .collect();
            Ok((dek, Some(wrapped)))
        }

        fn resolve_key_for_read(
            &self,
            _key_id: &str,
            wrapped_key: Option<&[u8]>,
        ) -> MasterKeyResult<MasterKeyBytes> {
            let wrapped =
                wrapped_key.ok_or_else(|| MasterKeyError::Failed("missing wrap".into()))?;
            if wrapped.len() != 32 {
                return Err(MasterKeyError::Failed("bad wrap length".into()));
            }
            let mut out = Zeroizing::new([0u8; 32]);
            for i in 0..32 {
                out[i] = wrapped[i] ^ self.kek[i];
            }
            Ok(out)
        }
    }

    #[test]
    fn aes_gcm_envelope_round_trips_uses_fresh_nonces_and_detects_tampering() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join("ks-home");
        let provider = MockKeyringProvider::new(SecretStorageBackend::MacosKeychain);

        let mut bundle = SecretBundle::default();
        bundle.set_global_api_key("sk-global-secret-1111");
        bundle.set_project_api_key("proj-alpha", "sk-proj-secret-2222");
        bundle.set_mcp_http_token("ks_token_3333");

        let backend = write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
            false,
        )
        .expect("write encrypted");
        assert_eq!(backend, SecretStorageBackend::MacosKeychain);

        let enc_path = encrypted_secrets_path(&ks_dir);
        let raw_first = fs::read_to_string(&enc_path).expect("read enc");
        assert!(!raw_first.contains("sk-global-secret-1111"));
        assert!(!raw_first.contains("sk-proj-secret-2222"));
        assert!(!raw_first.contains("ks_token_3333"));

        let loaded = read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .expect("read encrypted")
        .expect("bundle present");
        assert_eq!(loaded, bundle);

        // Second write must generate a fresh nonce and distinct ciphertext.
        write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
            false,
        )
        .expect("rewrite encrypted");
        let raw_second = fs::read_to_string(&enc_path).expect("read enc 2");
        let env1: EncryptedSecretsEnvelope = serde_json::from_str(&raw_first).unwrap();
        let env2: EncryptedSecretsEnvelope = serde_json::from_str(&raw_second).unwrap();
        assert_ne!(env1.nonce, env2.nonce);
        assert_ne!(env1.ciphertext, env2.ciphertext);

        // Tampering with AAD-bound `key_id` must fail authentication.
        let mut tampered = env2.clone();
        tampered.key_id = "deadbeefcafebabe".to_string();
        fs::write(&enc_path, serde_json::to_string_pretty(&tampered).unwrap()).unwrap();
        assert!(read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider)
        )
        .is_err());

        // Tampering with ciphertext bytes must fail authentication.
        let mut ct = BASE64.decode(&env2.ciphertext).unwrap();
        ct[0] ^= 0xff;
        let mut tampered_ct = env2.clone();
        tampered_ct.ciphertext = BASE64.encode(&ct);
        fs::write(
            &enc_path,
            serde_json::to_string_pretty(&tampered_ct).unwrap(),
        )
        .unwrap();
        assert!(read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider)
        )
        .is_err());

        // Wrong master key must fail authentication and record status.error until next success.
        fs::write(&enc_path, serde_json::to_string_pretty(&env2).unwrap()).unwrap();
        let other_provider = MockKeyringProvider::new(SecretStorageBackend::MacosKeychain);
        assert!(read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&other_provider)
        )
        .is_err());
        assert!(
            secret_storage_status_in_ks_dir(&ks_dir).error.is_some(),
            "failed decrypt must surface error in SecretStorageStatus"
        );
        // Successful read clears the recorded error.
        let recovered = read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .expect("recover read")
        .expect("bundle");
        assert_eq!(recovered, bundle);
        assert!(secret_storage_status_in_ks_dir(&ks_dir).error.is_none());
    }

    #[test]
    fn inline_wrapped_key_provider_round_trips_and_rejects_wrong_user_kek() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join("ks-win");
        let user_a = MockWrapProvider::new(0x5a);
        let user_b = MockWrapProvider::new(0xa5);

        let mut bundle = SecretBundle::default();
        bundle.set_global_api_key("sk-win-dpapi-9999");

        let backend = write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::OsKeyring,
            Some(&user_a),
            false,
        )
        .expect("write wrapped");
        assert_eq!(backend, SecretStorageBackend::WindowsDpapi);

        let env: EncryptedSecretsEnvelope =
            serde_json::from_str(&fs::read_to_string(encrypted_secrets_path(&ks_dir)).unwrap())
                .unwrap();
        assert!(env.wrapped_key.is_some());

        let loaded =
            read_secret_bundle_with_provider(&ks_dir, SecretStorePolicy::OsKeyring, Some(&user_a))
                .expect("read user a")
                .expect("some");
        assert_eq!(loaded.global_api_key.as_deref(), Some("sk-win-dpapi-9999"));

        assert!(
            read_secret_bundle_with_provider(&ks_dir, SecretStorePolicy::OsKeyring, Some(&user_b))
                .is_err(),
            "another user's KEK must not decrypt DPAPI-wrapped envelope"
        );

        // Cross-OS backend mismatch must report an explicit error instead of generic key-not-found.
        let mac_provider = MockKeyringProvider::new(SecretStorageBackend::MacosKeychain);
        let err = read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&mac_provider),
        )
        .expect_err("cross-OS mismatch must fail")
        .to_string();
        assert!(
            err.contains("windows_dpapi") && err.contains("macos_keychain"),
            "unexpected error: {err}"
        );

        // Explicit `File0600` policy must refuse to read or downgrade an existing `secrets.enc`
        // without touching any native OS keyring provider.
        assert!(
            read_secret_bundle_with_provider(&ks_dir, SecretStorePolicy::File0600, None).is_err()
        );
        assert!(write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::File0600,
            None,
            false,
        )
        .is_err());
        assert!(!fallback_secrets_path(&ks_dir).exists());
    }

    #[test]
    fn auto_mode_falls_back_to_0600_file_when_keyring_unavailable_and_upgrades_later() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join("ks-linux");
        let locked = MockKeyringProvider::unavailable(SecretStorageBackend::LinuxSecretService);
        let unlocked = MockKeyringProvider::new(SecretStorageBackend::LinuxSecretService);

        let mut bundle = SecretBundle::default();
        bundle.set_global_api_key("sk-headless-fallback");

        // Forced os_keyring fails when unavailable.
        assert!(write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::OsKeyring,
            Some(&locked),
            false,
        )
        .is_err());

        // Auto falls back cleanly to 0600 secrets.toml.
        let b1 = write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::Auto,
            Some(&locked),
            false,
        )
        .expect("fallback write");
        assert_eq!(b1, SecretStorageBackend::File0600);
        assert!(fallback_secrets_path(&ks_dir).is_file());
        assert!(!encrypted_secrets_path(&ks_dir).exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(fallback_secrets_path(&ks_dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Once keyring becomes available, next write upgrades to secrets.enc and removes secrets.toml.
        let b2 = write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::Auto,
            Some(&unlocked),
            false,
        )
        .expect("upgrade write");
        assert_eq!(b2, SecretStorageBackend::LinuxSecretService);
        assert!(encrypted_secrets_path(&ks_dir).is_file());
        assert!(!fallback_secrets_path(&ks_dir).exists());

        // Anti-downgrade guard: once secrets.enc exists, locked keyring MUST error instead of
        // silently downgrading back to secrets.toml.
        assert!(write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::Auto,
            Some(&locked),
            false,
        )
        .is_err());
        assert!(!fallback_secrets_path(&ks_dir).exists());
    }

    #[test]
    fn legacy_plaintext_config_migrates_to_encrypted_store_and_scrubs_config_toml() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join("ks-legacy");
        fs::create_dir_all(&ks_dir).unwrap();
        let legacy_cfg = r#"schema = 1

[vault]
default_mode = "adr_architect"
default_theme = "oasis"
default_camera = "3d"

[router]
enabled = true
provider = "openai"
model = "gpt-4.1"
models = ["gpt-4.1", "gpt-4.1-mini"]
base_url = "https://api.openai.com/v1"
api_key = "sk-legacy-global-1234"
override_global = false

[project_api_keys]
proj-alpha = "sk-legacy-proj-5678"

[mcp]
http_token = "ks_legacy_token_9999"
permission = "confirm_writes"

[agent]
permission = "confirm_writes"
"#;
        fs::write(ks_dir.join("config.toml"), legacy_cfg).unwrap();

        let provider = MockKeyringProvider::new(SecretStorageBackend::MacosKeychain);
        let outcome = migrate_legacy_secrets_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
            false,
        )
        .expect("migrate");
        assert!(outcome.migrated);
        assert_eq!(outcome.backend, SecretStorageBackend::MacosKeychain);

        // Plaintext secrets are scrubbed from config.toml while non-secret settings survive intact.
        let cleaned = fs::read_to_string(ks_dir.join("config.toml")).unwrap();
        assert!(!cleaned.contains("sk-legacy-global-1234"), "{cleaned}");
        assert!(!cleaned.contains("sk-legacy-proj-5678"), "{cleaned}");
        assert!(!cleaned.contains("ks_legacy_token_9999"), "{cleaned}");
        assert!(cleaned.contains("default_theme = \"oasis\""));
        assert!(cleaned.contains("permission = \"confirm_writes\""));
        assert!(cleaned.contains("model = \"gpt-4.1\""));

        // Encrypted store holds all three migrated secrets.
        let loaded = read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            loaded.global_api_key.as_deref(),
            Some("sk-legacy-global-1234")
        );
        assert_eq!(
            loaded
                .project_api_keys
                .get("proj-alpha")
                .map(String::as_str),
            Some("sk-legacy-proj-5678")
        );
        assert_eq!(
            loaded.mcp_http_token.as_deref(),
            Some("ks_legacy_token_9999")
        );

        // Running migration again is a no-op.
        let second = migrate_legacy_secrets_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
            false,
        )
        .expect("second migrate");
        assert!(!second.migrated);
    }

    #[test]
    fn validate_api_key_env_name_accepts_identifiers_and_rejects_raw_keys() {
        assert_eq!(validate_api_key_env_name("").unwrap(), "");
        assert_eq!(validate_api_key_env_name("  ").unwrap(), "");
        assert_eq!(
            validate_api_key_env_name(" OPENAI_API_KEY ").unwrap(),
            "OPENAI_API_KEY"
        );
        assert_eq!(validate_api_key_env_name("_CUSTOM_2").unwrap(), "_CUSTOM_2");

        let raw_key_err = validate_api_key_env_name("sk-123456-super-secret")
            .expect_err("raw key must be rejected")
            .to_string();
        assert!(
            !raw_key_err.contains("sk-123456-super-secret"),
            "error message must never echo a raw secret pasted into api_key_env: {raw_key_err}"
        );
        assert!(validate_api_key_env_name("123_BAD").is_err());
        assert!(validate_api_key_env_name("FOO=BAR").is_err());
        assert!(validate_api_key_env_name("FOO BAR").is_err());
    }

    #[test]
    fn corrupted_secret_store_files_are_never_silently_overwritten() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_enc = tmp.path().join("ks-corrupt-enc");
        fs::create_dir_all(&ks_enc).unwrap();
        let enc_path = encrypted_secrets_path(&ks_enc);
        fs::write(&enc_path, "{broken json").unwrap();

        let provider = MockKeyringProvider::new(SecretStorageBackend::MacosKeychain);
        assert!(update_secret_bundle_with_provider(
            &ks_enc,
            SecretStorePolicy::Auto,
            Some(&provider),
            false,
            |b| b.set_global_api_key("sk-new"),
        )
        .is_err());
        assert_eq!(fs::read_to_string(&enc_path).unwrap(), "{broken json");

        let ks_fb = tmp.path().join("ks-corrupt-fb");
        fs::create_dir_all(&ks_fb).unwrap();
        let fb_path = fallback_secrets_path(&ks_fb);
        fs::write(&fb_path, "[project_api_keys\nbroken").unwrap();
        assert!(update_secret_bundle_with_provider(
            &ks_fb,
            SecretStorePolicy::File0600,
            None,
            false,
            |b| b.set_global_api_key("sk-new"),
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(&fb_path).unwrap(),
            "[project_api_keys\nbroken"
        );
    }

    #[test]
    fn passive_read_avoids_repeated_keyring_prompts_until_interactive_retry_succeeds() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        struct CountingProvider {
            inner: MockKeyringProvider,
            locked: AtomicBool,
            read_calls: AtomicUsize,
        }

        impl MasterKeyProvider for CountingProvider {
            fn backend(&self) -> SecretStorageBackend {
                self.inner.backend()
            }

            fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
                self.inner.acquire_key_for_write(key_id)
            }

            fn resolve_key_for_read(
                &self,
                key_id: &str,
                wrapped_key: Option<&[u8]>,
            ) -> MasterKeyResult<MasterKeyBytes> {
                self.read_calls.fetch_add(1, Ordering::SeqCst);
                if self.locked.load(Ordering::SeqCst) {
                    return Err(MasterKeyError::Unavailable("user denied keychain".into()));
                }
                self.inner.resolve_key_for_read(key_id, wrapped_key)
            }
        }

        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join("ks-passive");
        let provider = CountingProvider {
            inner: MockKeyringProvider::new(SecretStorageBackend::MacosKeychain),
            locked: AtomicBool::new(false),
            read_calls: AtomicUsize::new(0),
        };
        let mut bundle = SecretBundle::default();
        bundle.set_global_api_key("sk-passive-test");
        write_secret_bundle_with_provider(
            &ks_dir,
            &bundle,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
            false,
        )
        .expect("write");

        // Lock the keyring: first passive read hits provider once, then subsequent passive reads
        // short-circuit without re-prompting.
        provider.locked.store(true, Ordering::SeqCst);
        assert!(read_secret_bundle_passive_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .is_err());
        assert_eq!(provider.read_calls.load(Ordering::SeqCst), 1);

        for _ in 0..5 {
            assert!(read_secret_bundle_passive_with_provider(
                &ks_dir,
                SecretStorePolicy::OsKeyring,
                Some(&provider),
            )
            .is_err());
        }
        assert_eq!(
            provider.read_calls.load(Ordering::SeqCst),
            1,
            "passive polls must not re-prompt OS keyring after denial"
        );

        // Unlock and perform an explicit interactive read: retries provider and unblocks passive reads.
        provider.locked.store(false, Ordering::SeqCst);
        let recovered = read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .expect("interactive retry")
        .expect("bundle");
        assert_eq!(recovered.global_api_key.as_deref(), Some("sk-passive-test"));
        assert_eq!(provider.read_calls.load(Ordering::SeqCst), 2);
        assert!(secret_storage_status_in_ks_dir(&ks_dir).error.is_none());

        // Passive reads now work again.
        let passive_ok = read_secret_bundle_passive_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .expect("passive recovered")
        .expect("bundle");
        assert_eq!(
            passive_ok.global_api_key.as_deref(),
            Some("sk-passive-test")
        );
    }

    #[test]
    fn external_master_key_rotation_evicts_stale_cached_key_and_recovers() {
        struct RotatingCacheProvider {
            cached: Mutex<HashMap<String, MasterKeyBytes>>,
            backing: Mutex<HashMap<String, MasterKeyBytes>>,
        }

        impl MasterKeyProvider for RotatingCacheProvider {
            fn backend(&self) -> SecretStorageBackend {
                SecretStorageBackend::MacosKeychain
            }

            fn acquire_key_for_write(&self, key_id: &str) -> MasterKeyResult<AcquiredMasterKey> {
                let mut back = self.backing.lock().unwrap();
                let key = if let Some(k) = back.get(key_id) {
                    k.clone()
                } else {
                    let k = generate_random_key()?;
                    back.insert(key_id.to_string(), k.clone());
                    k
                };
                self.cached
                    .lock()
                    .unwrap()
                    .insert(key_id.to_string(), key.clone());
                Ok((key, None))
            }

            fn resolve_key_for_read(
                &self,
                key_id: &str,
                _wrapped_key: Option<&[u8]>,
            ) -> MasterKeyResult<MasterKeyBytes> {
                if let Some(hit) = self.cached.lock().unwrap().get(key_id) {
                    return Ok(hit.clone());
                }
                let key = self
                    .backing
                    .lock()
                    .unwrap()
                    .get(key_id)
                    .cloned()
                    .ok_or_else(|| MasterKeyError::NotFound("missing".into()))?;
                self.cached
                    .lock()
                    .unwrap()
                    .insert(key_id.to_string(), key.clone());
                Ok(key)
            }

            fn invalidate_cached_key(&self, key_id: &str) -> bool {
                self.cached.lock().unwrap().remove(key_id).is_some()
            }
        }

        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join("ks-rotate");
        let provider = RotatingCacheProvider {
            cached: Mutex::new(HashMap::new()),
            backing: Mutex::new(HashMap::new()),
        };

        let mut b1 = SecretBundle::default();
        b1.set_global_api_key("sk-before-rotation");
        write_secret_bundle_with_provider(
            &ks_dir,
            &b1,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
            false,
        )
        .expect("write v1");

        // Simulate another process rotating both the OS keyring entry and `secrets.enc` while
        // `provider.cached` still holds the old master key!
        let key_id = compute_key_id(&ks_dir);
        let new_key = generate_random_key().unwrap();
        provider
            .backing
            .lock()
            .unwrap()
            .insert(key_id.clone(), new_key.clone());
        let mut b2 = SecretBundle::default();
        b2.set_global_api_key("sk-after-rotation");
        commit_sealed_envelope(
            &ks_dir,
            &b2,
            SecretStorageBackend::MacosKeychain,
            &key_id,
            &new_key,
            None,
        )
        .expect("external rotate write");

        let loaded = read_secret_bundle_with_provider(
            &ks_dir,
            SecretStorePolicy::OsKeyring,
            Some(&provider),
        )
        .expect("read must evict stale cache and recover")
        .expect("bundle");
        assert_eq!(loaded.global_api_key.as_deref(), Some("sk-after-rotation"));
    }

    #[cfg(unix)]
    #[test]
    fn wait_child_with_timeout_captures_output_and_kills_stalled_processes() {
        let ok_child = std::process::Command::new("sh")
            .args(["-c", "printf 'hello-secret'"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("spawn ok");
        let out = wait_child_with_timeout(ok_child, std::time::Duration::from_secs(2), "lookup")
            .expect("ok child");
        assert!(out.status.success());
        assert_eq!(out.stdout.as_slice(), b"hello-secret");
        assert!(out.stderr.is_empty());

        let slow_child = std::process::Command::new("sh")
            .args(["-c", "sleep 10"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("spawn slow");
        let err =
            wait_child_with_timeout(slow_child, std::time::Duration::from_millis(80), "lookup")
                .err()
                .expect("slow child must time out");
        assert!(matches!(err, MasterKeyError::Unavailable(_)));
    }
}
