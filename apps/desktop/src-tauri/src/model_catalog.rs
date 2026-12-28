//! One offline catalog for the settings picker, chat and both extraction paths.
//! Automatic refresh requires an expired or missing snapshot. Manual refresh bypasses age only.
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
    sync::{Arc, Mutex},
};

use anyhow::{ensure, Result};
use chrono::{DateTime, Months};
use keystave_model_catalog::{download, now, CatalogModel, EffortProvider, Snapshot};
use serde::Serialize;

const BUNDLED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/models.json.gz"));
const CACHE: &str = "model-catalog-v1.json.gz";

#[derive(Default)]
pub struct Catalog {
    current: Mutex<Option<Arc<Snapshot>>>,
}

#[derive(Default, Serialize)]
pub struct CatalogResult {
    provider_id: Option<String>,
    provider_name: String,
    models: Vec<CatalogModel>,
}

#[derive(Clone, Copy, PartialEq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogAction {
    Local,
    Auto,
    Manual,
}

#[derive(Serialize)]
pub struct EffortCatalog {
    updated_at: u64,
    stale: bool,
    effort: Option<BTreeMap<String, EffortProvider>>,
}

fn expired(updated_at: u64, time: u64) -> bool {
    DateTime::from_timestamp(updated_at as i64, 0)
        .and_then(|date| date.checked_add_months(Months::new(1)))
        .is_none_or(|until| time > until.timestamp() as u64)
}

fn read_cache(home: &Path) -> Option<Snapshot> {
    if keystave_core::is_untrusted_project_ks_home(home, None) {
        return None;
    }
    let path = home.join(CACHE);
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 16 * 1024 * 1024 {
        return None;
    }
    Snapshot::decode(&fs::read(path).ok()?).ok()
}

fn newest(bundled: &[u8], home: &Path) -> Option<Snapshot> {
    Snapshot::decode(bundled)
        .ok()
        .into_iter()
        .chain(read_cache(home))
        .max_by_key(|s| s.updated_at)
}

impl Catalog {
    fn local(&self, home: &Path) -> Option<Arc<Snapshot>> {
        let mut current = self.current.lock().unwrap_or_else(|e| e.into_inner());
        if current.is_none() {
            *current = newest(BUNDLED, home).map(Arc::new);
        }
        current.clone()
    }

    pub fn models(&self, home: &Path, provider: &str, base_url: &str) -> CatalogResult {
        let Some(snapshot) = self.local(home) else {
            return CatalogResult::default();
        };
        let Some(id) = match_provider(&snapshot.effort, provider, base_url) else {
            return CatalogResult::default();
        };
        let entry = &snapshot.providers[id];
        CatalogResult {
            provider_id: Some(id.into()),
            provider_name: entry.name.clone(),
            models: entry.models.clone(),
        }
    }

    pub fn efforts(&self, home: &Path, known: u64, action: CatalogAction) -> Result<EffortCatalog> {
        let time = now();
        let mut selected = self.local(home);
        if action != CatalogAction::Local {
            match refresh_if_due(
                home,
                selected.as_deref(),
                time,
                action == CatalogAction::Manual,
                download,
            ) {
                Ok(Some(next)) => {
                    let mut current = self.current.lock().unwrap_or_else(|e| e.into_inner());
                    if current
                        .as_ref()
                        .is_none_or(|prev| next.updated_at > prev.updated_at)
                    {
                        *current = Some(Arc::new(next));
                    }
                    selected = current.clone();
                }
                Ok(None) => {}
                Err(err) => return Err(err),
            }
        }
        let updated_at = selected.as_ref().map_or(0, |s| s.updated_at);
        Ok(EffortCatalog {
            updated_at,
            stale: selected.is_none() || expired(updated_at, time),
            effort: selected
                .filter(|s| s.updated_at > known)
                .map(|s| s.effort.clone()),
        })
    }
}

// The process lock covers the disk recheck and replacement, never the in-memory
// reads. A slow download cannot block settings, chat, or an extraction request.
fn refresh_if_due(
    home: &Path,
    local: Option<&Snapshot>,
    time: u64,
    force: bool,
    fetch: impl FnOnce() -> Result<Snapshot>,
) -> Result<Option<Snapshot>> {
    if !force && local.is_some_and(|s| !expired(s.updated_at, time)) {
        return Ok(None);
    }
    ensure!(
        !keystave_core::is_untrusted_project_ks_home(home, None),
        "Invalid catalog home"
    );
    let mut dir = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
    dir.recursive(true).create(home)?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(home.join("model-catalog.lock"))?;
    lock.lock()?;
    let disk = read_cache(home);
    if !force && disk.as_ref().is_some_and(|s| !expired(s.updated_at, time)) {
        return Ok(disk);
    }
    let next = fetch()?;
    let previous = local
        .into_iter()
        .chain(disk.as_ref())
        .map(|s| s.updated_at)
        .max()
        .unwrap_or(0);
    if next.updated_at == previous {
        return Ok(disk);
    }
    ensure!(
        next.updated_at > previous,
        "Refusing an older model catalog"
    );
    let bytes = next.encode()?;
    Snapshot::decode(&bytes)?;
    let mut staged = tempfile::NamedTempFile::new_in(home)?;
    staged.write_all(&bytes)?;
    staged.as_file().sync_all()?;
    staged.persist(home.join(CACHE))?;
    Ok(Some(next))
}

fn match_provider<'a>(
    catalog: &'a BTreeMap<String, EffortProvider>,
    provider: &str,
    base_url: &str,
) -> Option<&'a str> {
    if provider.trim().eq_ignore_ascii_case("openai") {
        return catalog.contains_key("openai").then_some("openai");
    }
    let host = url_host(base_url)?;
    if host == "localhost" || host.starts_with("127.") || host == "[::1]" || host == "0.0.0.0" {
        return None;
    }
    let base = base_url.trim().trim_end_matches('/');
    catalog
        .iter()
        .filter_map(|(id, entry)| Some((id.as_str(), entry.api.as_deref()?)))
        .filter(|(_, api)| url_host(api).as_deref() == Some(host.as_str()))
        .min_by_key(|(id, api)| (api.trim_end_matches('/') != base, id.len()))
        .map(|(id, _)| id)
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(at: u64) -> Snapshot {
        let index = json!({
            "openai": { "name": "OpenAI", "models": {
                "gpt-old": { "id": "gpt-old", "name": "GPT Old", "release_date": "2024-01-01" },
                "gpt-new": { "id": "gpt-new", "name": "GPT New", "reasoning": true, "tool_call": true,
                    "reasoning_options":[{"type":"effort","values":["none","low","high"]}],"release_date": "2026-05-01", "limit": { "context": 400000 } },
                "embed": { "id": "embed", "modalities": { "input": ["text"], "output": ["embedding"] } }
            }},
            "deepseek": { "name": "DeepSeek", "api": "https://api.deepseek.com", "models": {
                "deepseek-chat": { "id": "deepseek-chat", "name": "DeepSeek Chat" }
            }},
            "alibaba": { "name": "Alibaba", "api": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "models": {} },
            "alibaba-coding-plan": { "name": "Plan", "api": "https://dashscope-intl.aliyuncs.com/apps/v1", "models": {} }
        });
        let codex = json!({"id": "openai-codex","models":{
            "gpt-new":{"capabilities":{"reasoning":{"supported":true,"effort":["low","high"]}}}
        }});
        Snapshot::project(&index, &codex, at).unwrap()
    }

    #[test]
    fn official_providers_map_by_id() {
        let catalog = Catalog {
            current: Mutex::new(Some(Arc::new(fixture(1)))),
        };
        let result = catalog.models(Path::new(""), "openai", "https://proxy.example/v1");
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
        let c = fixture(1).effort;
        assert_eq!(
            match_provider(&c, "openai-compatible", "https://api.deepseek.com/v1"),
            Some("deepseek")
        );
        assert_eq!(
            match_provider(
                &c,
                "openai-compatible",
                "https://dashscope-intl.aliyuncs.com/apps/v1/"
            ),
            Some("alibaba-coding-plan")
        );
        assert_eq!(
            match_provider(
                &c,
                "openai-compatible",
                "https://dashscope-intl.aliyuncs.com/x"
            ),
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
        assert!(match_provider(&c, "openai-compatible", "https://unknown.example/v1").is_none());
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

    #[test]
    fn a_newer_download_survives_an_app_upgrade_and_the_bundle_can_overtake_it() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        assert!(newest(&[], home).is_none());
        refresh_if_due(home, None, 100, false, || Ok(fixture(100))).unwrap();
        let cached = fs::read(home.join(CACHE)).unwrap();
        for (bundled, winner) in [(90, 100), (100, 100), (110, 110)] {
            let current = newest(&fixture(bundled).encode().unwrap(), home).unwrap();
            assert_eq!(current.updated_at, winner);
            assert!(
                refresh_if_due(home, Some(&current), 120, false, || panic!("fresh catalog"))
                    .unwrap()
                    .is_none()
            );
            assert_eq!(fs::read(home.join(CACHE)).unwrap(), cached);
        }
        assert_eq!(newest(b"bad seed", home).unwrap().updated_at, 100);
        fs::write(home.join(CACHE), b"broken").unwrap();
        assert_eq!(newest(&cached, home).unwrap().updated_at, 100);
    }

    #[test]
    fn a_calendar_month_includes_the_last_day_then_auto_refreshes_and_rechecks_disk() {
        let jan = DateTime::parse_from_rfc3339("2028-01-31T01:00:00Z")
            .unwrap()
            .timestamp() as u64;
        let feb = DateTime::parse_from_rfc3339("2028-02-29T01:00:00Z")
            .unwrap()
            .timestamp() as u64;
        let dir = tempfile::tempdir().unwrap();
        let stale = fixture(jan);
        let home = dir.path();
        assert!(!expired(jan, feb));
        let current = refresh_if_due(home, Some(&stale), feb + 1, false, || Ok(fixture(feb + 1)))
            .unwrap()
            .unwrap();
        assert_eq!(current.updated_at, feb + 1);
        let second = refresh_if_due(home, Some(&stale), feb + 2, false, || {
            panic!("duplicate download")
        })
        .unwrap()
        .unwrap();
        assert_eq!(second.updated_at, feb + 1);
    }

    #[test]
    fn manual_refresh_bypasses_age_but_never_downgrades_or_publishes_failed_downloads() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let first = fixture(10);
        let current = refresh_if_due(home, Some(&first), 20, true, || Ok(fixture(20)))
            .unwrap()
            .unwrap();
        assert_eq!(current.updated_at, 20);
        let before = fs::read(home.join(CACHE)).unwrap();
        for candidate in [
            Err(anyhow::anyhow!("offline")),
            Ok(fixture(19)),
            Ok(Snapshot {
                effort: BTreeMap::new(),
                ..fixture(21)
            }),
        ] {
            assert!(refresh_if_due(home, Some(&first), 21, true, || candidate).is_err());
            assert_eq!(fs::read(home.join(CACHE)).unwrap(), before);
        }
    }
}
