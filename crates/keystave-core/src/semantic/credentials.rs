//! Authorize host credentials against persisted settings and registered projects.
//! Passive inspection never opens the active credential path.

use std::fs;
use std::path::Path;

use crate::error::{KeystaveError, Result};
use crate::vault::{validate_api_key_env_name, RouterSection, Vault, VaultConfigFile};

use super::config::{
    canonical_http_origin, canonical_or_logical_path, is_untrusted_project_ks_home,
    parse_http_url_origin, SemanticProviderKind, SemanticRecallConfig,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ResolvedKeySource {
    Local,
    DedicatedSecret,
    Env,
    ByokReused,
    None,
}

impl ResolvedKeySource {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::DedicatedSecret => "dedicated_secret",
            Self::Env => "env",
            Self::ByokReused => "byok_reused",
            Self::None => "none",
        }
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    canonical_or_logical_path(a) == canonical_or_logical_path(b)
}

/// Resolves the host-registered `project_id` in `<ks_home>/projects.json` for `project_root`
/// by canonical path equality. Never trusts untrusted `<project_root>/.keystave/project.json`
/// when authorizing access to `~/.keystave/secrets.enc` `project_api_keys`.
fn resolve_registered_project_id(ks_home: &Path, project_root: &Path) -> Option<String> {
    let entries = crate::projects::read_registered_projects_in_home(ks_home);
    for entry in entries {
        if !entry.path.trim().is_empty() && same_path(Path::new(&entry.path), project_root) {
            let clean = entry.project_id.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn read_non_secret_router_toml(ks_dir: &Path) -> RouterSection {
    fs::read_to_string(ks_dir.join("config.toml"))
        .ok()
        .and_then(|raw| toml::from_str::<VaultConfigFile>(&raw).ok())
        .map(|cfg| cfg.router)
        .unwrap_or_default()
}

/// Resolves the effective non-secret BYOK router metadata (`provider`, `base_url`, `api_key_env`,
/// optional registered `project_id`, and whether `router.api_key_env` is trusted) respecting
/// `<project_root>/.keystave/config.toml` `override_global`, and checks whether it is
/// OpenAI-compatible and shares the exact origin `(scheme, host, port)` with `norm_embed_url`.
///
/// Security invariants:
/// - Resolves per-project `project_id` strictly from `<ks_home>/projects.json` by canonical path
///   match (never trusting `.keystave/project.json`).
/// - Under project-local `override_global = true`, `allow_router_env` is `false` so an untrusted
///   project `.keystave/config.toml` cannot trigger automatic exfiltration of host env vars.
fn resolve_matching_byok_router_meta(
    ks_home: &Path,
    project_root: Option<&Path>,
    norm_embed_url: &str,
) -> Option<(RouterSection, Option<String>, bool)> {
    let embed_origin = parse_http_url_origin(norm_embed_url)?;
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return None;
    }
    let (router, proj_pid, allow_router_env) = if let Some(root) = project_root {
        let proj_ks_dir = root.join(".keystave");
        let proj_router = read_non_secret_router_toml(&proj_ks_dir);
        if proj_router.override_global {
            let registered_pid = resolve_registered_project_id(ks_home, root);
            (proj_router, registered_pid, false)
        } else {
            (read_non_secret_router_toml(ks_home), None, true)
        }
    } else {
        (read_non_secret_router_toml(ks_home), None, true)
    };

    // Never reuse keys for a protocol the capture client does not support.
    let provider = router.provider.trim().to_ascii_lowercase();
    if !matches!(
        provider.as_str(),
        "openai"
            | "openai-compatible"
            | "ollama"
            | "lmstudio"
            | "magpie"
            | "deepseek"
            | "openrouter"
    ) {
        return None;
    }
    // Never reuse keys belonging to a different vendor origin.
    let router_origin = parse_http_url_origin(&router.base_url)?;
    if router_origin != embed_origin {
        return None;
    }
    Some((router, proj_pid, allow_router_env))
}

pub(super) fn resolve_embedding_api_key_passive(
    ks_home: &Path,
    project_root: Option<&Path>,
    saved: &SemanticRecallConfig,
    effective: &SemanticRecallConfig,
) -> (bool, ResolvedKeySource) {
    if effective.provider != SemanticProviderKind::OpenaiCompat {
        return (false, ResolvedKeySource::Local);
    }
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return (false, ResolvedKeySource::None);
    }
    let pid = project_root
        .and_then(|root| resolve_registered_project_id(ks_home, root))
        .unwrap_or_default();
    let (has_dedicated, emb_origin, has_global_byok, has_proj_byok) =
        Vault::read_semantic_passive_secrets_in_ks_dir(ks_home, &pid);

    let Ok(norm_url) = effective.normalized_base_url() else {
        return (has_dedicated, ResolvedKeySource::None);
    };
    let current_origin = canonical_http_origin(&norm_url);
    let endpoint_matches_saved = saved.provider == effective.provider
        && saved.normalized_base_url().ok().as_deref() == Some(norm_url.as_str());

    if !endpoint_matches_saved {
        return (has_dedicated, ResolvedKeySource::None);
    }
    let dedicated_origin_ok = match (emb_origin.as_deref(), current_origin.as_deref()) {
        (Some(bound), Some(cur)) => bound == cur,
        (None, _) => true,
        (Some(_), None) => false,
    };
    if has_dedicated && dedicated_origin_ok {
        return (true, ResolvedKeySource::DedicatedSecret);
    }
    if !effective.api_key_env.trim().is_empty()
        && effective.api_key_env.trim() == saved.api_key_env.trim()
    {
        if let Ok(env_name) = validate_api_key_env_name(&effective.api_key_env) {
            if !env_name.is_empty()
                && std::env::var(&env_name)
                    .ok()
                    .is_some_and(|v| !v.trim().is_empty())
            {
                return (has_dedicated, ResolvedKeySource::Env);
            }
        }
    }
    if saved.reuse_byok_key && effective.reuse_byok_key {
        if let Some((router, proj_pid, allow_router_env)) =
            resolve_matching_byok_router_meta(ks_home, project_root, &norm_url)
        {
            let has_stored = if proj_pid.is_some() {
                has_proj_byok
            } else if allow_router_env {
                has_global_byok
            } else {
                false
            };
            let has_env = allow_router_env
                && !router.api_key_env.trim().is_empty()
                && validate_api_key_env_name(&router.api_key_env)
                    .ok()
                    .and_then(|n| std::env::var(&n).ok())
                    .is_some_and(|v| !v.trim().is_empty());
            if has_stored || has_env {
                return (has_dedicated, ResolvedKeySource::ByokReused);
            }
        }
    }
    (has_dedicated, ResolvedKeySource::None)
}

/// Resolves an authorized embedding API key with strict anti-exfiltration enforcement:
/// - Built-in E5 and `ollama` never receives any API key.
/// - `draft_api_key` (only from explicit Test Connection form) is used directly when supplied.
/// - Persisted secrets (`embedding_api_key` bound to its saved origin, or same-origin
///   OpenAI-compatible BYOK key when `saved.reuse_byok_key && effective.reuse_byok_key`) and
///   `api_key_env` are ONLY resolved when `(effective.provider, norm_url)` matches `saved`
///   (and `effective.api_key_env == saved.api_key_env`), preventing untrusted `settings_override`
///   payloads or project files from exfiltrating host secrets or arbitrary environment variables.
pub(super) fn resolve_authorized_api_key(
    ks_home: &Path,
    project_root: Option<&Path>,
    saved: &SemanticRecallConfig,
    effective: &SemanticRecallConfig,
    norm_url: &str,
    draft_api_key: Option<&str>,
) -> Result<(Option<String>, ResolvedKeySource)> {
    if effective.provider != SemanticProviderKind::OpenaiCompat {
        return Ok((None, ResolvedKeySource::Local));
    }
    if let Some(draft) = draft_api_key.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok((Some(draft.to_string()), ResolvedKeySource::DedicatedSecret));
    }
    if is_untrusted_project_ks_home(ks_home, project_root) {
        return Ok((None, ResolvedKeySource::None));
    }
    let endpoint_matches_saved = saved.provider == effective.provider
        && saved.normalized_base_url().ok().as_deref() == Some(norm_url);
    if !endpoint_matches_saved {
        return Ok((None, ResolvedKeySource::None));
    }
    let current_origin = canonical_http_origin(norm_url);
    if let Some((key, bound_origin)) =
        Vault::try_read_embedding_api_key_with_origin_from_ks_dir(ks_home)?
    {
        let origin_ok = match (bound_origin.as_deref(), current_origin.as_deref()) {
            (Some(bound), Some(cur)) => bound == cur,
            (None, _) => true,
            (Some(_), None) => false,
        };
        if origin_ok {
            return Ok((Some(key), ResolvedKeySource::DedicatedSecret));
        }
    }
    if !effective.api_key_env.trim().is_empty() {
        if effective.api_key_env.trim() != saved.api_key_env.trim() {
            return Err(KeystaveError::InvalidInput(
                "Unsaved api_key_env override cannot be read before saving plugin settings"
                    .to_string(),
            ));
        }
        let env_name = validate_api_key_env_name(&effective.api_key_env)?;
        if !env_name.is_empty() {
            if let Ok(val) = std::env::var(&env_name) {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Ok((Some(trimmed.to_string()), ResolvedKeySource::Env));
                }
            }
        }
    }
    if saved.reuse_byok_key && effective.reuse_byok_key {
        if let Some((router, proj_pid, allow_router_env)) =
            resolve_matching_byok_router_meta(ks_home, project_root, norm_url)
        {
            if let Some(pid) = proj_pid {
                if let Some(proj_key) = Vault::try_read_project_api_key_from_ks_dir(ks_home, &pid)?
                {
                    return Ok((Some(proj_key), ResolvedKeySource::ByokReused));
                }
            } else if allow_router_env {
                let global_router = Vault::try_read_router_config_from_ks_dir(ks_home)?;
                if !global_router.api_key.trim().is_empty() {
                    return Ok((
                        Some(global_router.api_key.trim().to_string()),
                        ResolvedKeySource::ByokReused,
                    ));
                }
            }
            if allow_router_env && !router.api_key_env.trim().is_empty() {
                if let Ok(env_name) = validate_api_key_env_name(&router.api_key_env) {
                    if let Ok(val) = std::env::var(&env_name) {
                        let trimmed = val.trim();
                        if !trimmed.is_empty() {
                            return Ok((Some(trimmed.to_string()), ResolvedKeySource::ByokReused));
                        }
                    }
                }
            }
        }
    }
    Ok((None, ResolvedKeySource::None))
}
