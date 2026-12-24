//! Host-side Tauri v2 in-app updater bridge (`tauri-plugin-updater`).
//!
//! All HTTPS manifest checks, Ed25519 / Minisign signature verification and archive extraction
//! stay inside the Rust host so the webview CSP (`connect-src 'self' ipc: http://ipc.localhost`)
//! remains strictly loopback/IPC-only.

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const RELEASES_LATEST_URL: &str = "https://github.com/vzt7/keystave/releases/latest";

// The default channel stays in tauri.conf.json for existing installations.
// The bundled build must never silently lose its offline model on update.
#[cfg(feature = "bundled-model")]
fn bundled_feed() -> tauri::Url {
    format!("{RELEASES_LATEST_URL}/download/latest-bundled.json")
        .parse()
        .expect("static HTTPS updater URL")
}

/// Holds the most recently discovered [`Update`] and guards against concurrent installs.
#[derive(Default)]
pub struct UpdaterSlot {
    pending: Mutex<Option<Update>>,
    installing: AtomicBool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct AppUpdateStatus {
    pub current_version: String,
    pub available: bool,
    pub version: Option<String>,
    pub pub_date: Option<String>,
    pub body: Option<String>,
    pub release_url: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UpdateInstallEvent {
    Progress {
        downloaded_bytes: u64,
        total_bytes: Option<u64>,
    },
    Downloaded,
    Installed,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct UpdateInstallOutcome {
    pub version: String,
    pub restart_required: bool,
}

struct InstallGuard<'a>(&'a AtomicBool);

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub fn release_url_for_version(version: Option<&str>) -> String {
    match version.map(str::trim).filter(|v| !v.is_empty()) {
        Some(ver) => format!(
            "https://github.com/vzt7/keystave/releases/tag/v{}",
            ver.trim_start_matches('v')
        ),
        None => RELEASES_LATEST_URL.to_string(),
    }
}

fn status_from_update(current_version: &str, update: Option<&Update>) -> AppUpdateStatus {
    match update {
        Some(u) => {
            let pub_date = u
                .date
                .map(|d| format!("{:04}-{:02}-{:02}", d.year(), d.month() as u8, d.day()));
            AppUpdateStatus {
                current_version: current_version.to_string(),
                available: true,
                version: Some(u.version.clone()),
                pub_date,
                body: u.body.clone(),
                release_url: release_url_for_version(Some(&u.version)),
            }
        }
        None => AppUpdateStatus {
            current_version: current_version.to_string(),
            available: false,
            version: None,
            pub_date: None,
            body: None,
            release_url: RELEASES_LATEST_URL.to_string(),
        },
    }
}

pub async fn check<R: Runtime>(
    app: &AppHandle<R>,
    slot: &UpdaterSlot,
    check_remote: bool,
) -> Result<AppUpdateStatus, String> {
    let current_version = app.package_info().version.to_string();
    if !check_remote {
        let guard = slot
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        return Ok(status_from_update(&current_version, guard.as_ref()));
    }

    let builder = app.updater_builder().timeout(Duration::from_secs(30));
    #[cfg(feature = "bundled-model")]
    let builder = builder
        .endpoints(vec![bundled_feed()])
        .map_err(|e| format!("{e:#}"))?;
    let updater = builder.build().map_err(|e| format!("{e:#}"))?;
    let found = updater.check().await.map_err(|e| format!("{e:#}"))?;
    let status = status_from_update(&current_version, found.as_ref());
    let mut guard = slot
        .pending
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = found;
    Ok(status)
}

// Never hold a release permit during the download. The Windows installer
// exits the process on success. If it returns, drop the permit and let the
// same editor continue accepting input and handling close requests.
async fn download_then_install<P>(
    download: impl Future<Output = Result<Vec<u8>, String>>,
    release: impl Future<Output = Result<Option<P>, String>>,
    allow_exit: &AtomicBool,
    install: impl FnOnce(Vec<u8>) -> Result<(), String>,
) -> Result<(), String> {
    let bytes = download.await?;
    let permit = release.await?;
    if permit.is_some() {
        allow_exit.store(true, Ordering::Release);
    }
    let result = install(bytes);
    if permit.is_some() {
        allow_exit.store(false, Ordering::Release);
    }
    result
}

pub async fn install_pending<P>(
    slot: &UpdaterSlot,
    allow_exit: &AtomicBool,
    on_event: Channel<UpdateInstallEvent>,
    release: impl Future<Output = Result<Option<P>, String>>,
) -> Result<UpdateInstallOutcome, String> {
    if slot.installing.swap(true, Ordering::AcqRel) {
        return Err("an update installation is already in progress".to_string());
    }
    let _guard = InstallGuard(&slot.installing);

    let mut update = {
        let guard = slot
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.clone()
    }
    .ok_or_else(|| "no pending update; run app_update_check first".to_string())?;

    // The plugin has a separate timeout field on the update package itself.
    update.timeout = Some(Duration::from_secs(600));
    let mut downloaded_bytes: u64 = 0;
    let download = async {
        update
            .download(
                |chunk_len, total_bytes| {
                    downloaded_bytes = downloaded_bytes.saturating_add(chunk_len as u64);
                    let _ = on_event.send(UpdateInstallEvent::Progress {
                        downloaded_bytes,
                        total_bytes,
                    });
                },
                || {
                    let _ = on_event.send(UpdateInstallEvent::Downloaded);
                },
            )
            .await
            .map_err(|err| format!("{err:#}"))
    };
    download_then_install(download, release, allow_exit, |bytes| {
        update.install(bytes).map_err(|err| format!("{err:#}"))
    })
    .await?;

    {
        let mut guard = slot
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = None;
    }
    let _ = on_event.send(UpdateInstallEvent::Installed);

    Ok(UpdateInstallOutcome {
        version: update.version,
        restart_required: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "bundled-model")]
    #[test]
    fn bundled_installs_use_a_separate_signed_feed() {
        assert_eq!(
            bundled_feed().as_str(),
            "https://github.com/vzt7/keystave/releases/latest/download/latest-bundled.json"
        );
    }

    #[test]
    fn updater_only_requests_release_after_download_and_obeys_editor_veto() {
        for (downloaded, approved) in [(false, false), (true, false), (true, true)] {
            let allow_exit = AtomicBool::new(false);
            let requested = AtomicBool::new(false);
            let installed = AtomicBool::new(false);
            let result = tauri::async_runtime::block_on(download_then_install(
                async {
                    assert!(!requested.load(Ordering::Acquire));
                    assert!(!allow_exit.load(Ordering::Acquire));
                    downloaded
                        .then_some(vec![42])
                        .ok_or_else(|| "timeout".to_owned())
                },
                async {
                    requested.store(true, Ordering::Release);
                    assert!(!allow_exit.load(Ordering::Acquire));
                    approved
                        .then_some(Some(()))
                        .ok_or_else(|| "draft".to_owned())
                },
                &allow_exit,
                |bytes| {
                    assert_eq!(bytes, [42]);
                    assert!(allow_exit.load(Ordering::Acquire));
                    installed.store(true, Ordering::Release);
                    Err("installer failed".to_owned())
                },
            ));
            assert!(result.is_err());
            assert_eq!(requested.load(Ordering::Acquire), downloaded);
            assert_eq!(installed.load(Ordering::Acquire), downloaded && approved);
            assert!(!allow_exit.load(Ordering::Acquire));
        }
    }

    #[test]
    fn release_url_normalizes_leading_v_and_falls_back_to_latest() {
        assert_eq!(release_url_for_version(None), RELEASES_LATEST_URL);
        assert_eq!(release_url_for_version(Some("  ")), RELEASES_LATEST_URL);
        assert_eq!(
            release_url_for_version(Some("0.2.0")),
            "https://github.com/vzt7/keystave/releases/tag/v0.2.0"
        );
        assert_eq!(
            release_url_for_version(Some("v0.2.0")),
            "https://github.com/vzt7/keystave/releases/tag/v0.2.0"
        );
    }
}
