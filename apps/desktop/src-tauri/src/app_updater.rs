//! Host-side Tauri v2 in-app updater bridge (`tauri-plugin-updater`).
//!
//! All HTTPS manifest checks, Ed25519 / Minisign signature verification and archive extraction
//! stay inside the Rust host so the webview CSP (`connect-src 'self' ipc: http://ipc.localhost`)
//! remains strictly loopback/IPC-only.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const RELEASES_LATEST_URL: &str = "https://github.com/vzt7/keystave/releases/latest";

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

    let updater = app.updater().map_err(|e| format!("{e:#}"))?;
    let found = updater.check().await.map_err(|e| format!("{e:#}"))?;
    let status = status_from_update(&current_version, found.as_ref());
    let mut guard = slot
        .pending
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *guard = found;
    Ok(status)
}

impl UpdaterSlot {
    pub fn has_pending(&self) -> bool {
        self.pending
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .is_some()
    }
}

pub async fn install_pending(
    slot: &UpdaterSlot,
    allow_exit: &AtomicBool,
    on_event: Channel<UpdateInstallEvent>,
) -> Result<UpdateInstallOutcome, String> {
    if slot.installing.swap(true, Ordering::AcqRel) {
        return Err("an update installation is already in progress".to_string());
    }
    let _guard = InstallGuard(&slot.installing);

    let update = {
        let guard = slot
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.clone()
    }
    .ok_or_else(|| "no pending update; run app_update_check first".to_string())?;

    // Windows installers exit the host process at the end of `download_and_install`; permit exit
    // before launching so the lightweight-mode `ExitRequested` guard never blocks the installer.
    if cfg!(target_os = "windows") {
        allow_exit.store(true, Ordering::Release);
    }

    let mut downloaded_bytes: u64 = 0;
    let install_res = update
        .download_and_install(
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
        .await;

    if cfg!(target_os = "windows") {
        // An installer that returns leaves a live editor in the process.
        allow_exit.store(false, Ordering::Release);
    }
    install_res.map_err(|err| format!("{err:#}"))?;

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
