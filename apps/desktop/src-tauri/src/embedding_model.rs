//! Global model management, separate from enabling a plugin or authorizing
//! a project. Only the native picker supplies a path. No MCP tool exposes it.
use crate::TauriHostBridge;
use anyhow::{ensure, Result};
use keystave_core::embedding::{
    download_local_model, import_local_model, local_model_download_allowed, local_model_state,
    set_local_model_download_allowed,
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::atomic::AtomicBool};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelAction {
    Status,
    Download,
    Import,
    Revoke,
}

impl TauriHostBridge {
    /// Called on a blocking worker. Never hold the controller or a project
    /// lock across the file picker, download, verification or installation.
    pub fn embedding_model(
        &self,
        action: ModelAction,
        pick_archive: impl FnOnce() -> Option<PathBuf>,
    ) -> Result<Value> {
        let ctx = self
            .read_context
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let home = &ctx.home_dir;
        ensure!(
            !keystave_core::is_untrusted_project_ks_home(home, ctx.active_project_root.as_deref()),
            "Invalid model cache location"
        );
        match action {
            ModelAction::Status => {}
            ModelAction::Revoke => {
                set_local_model_download_allowed(home, false)?;
                self.organizer_index.download.cancel();
            }
            ModelAction::Download => {
                set_local_model_download_allowed(home, true)?;
                download_local_model(home, &AtomicBool::new(false))?;
            }
            ModelAction::Import => {
                let Some(path) = pick_archive() else {
                    return Ok(Value::Null);
                };
                import_local_model(home, &path)?;
            }
        }
        if matches!(action, ModelAction::Download | ModelAction::Import) {
            // Wake the active project only if it already chose local recall.
            // Installing a model for the organizer never triggers remote embeddings.
            let active = self
                .read_context
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let cfg =
                keystave_core::load_semantic_config(home, active.active_project_root.as_deref());
            if cfg.provider == keystave_core::SemanticProviderKind::Builtin {
                self.maybe_schedule_auto_semantic_sync();
            }
        }
        Ok(json!({
            "model": local_model_state(home),
            "allowed": local_model_download_allowed(home),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_setup_is_passive_without_a_project_and_rejects_invalid_imports() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let bridge = TauriHostBridge::open_workspace(home.clone(), None, 640, 480).unwrap();
        let status = || {
            bridge
                .embedding_model(ModelAction::Status, || panic!())
                .unwrap()
        };
        assert_eq!(status(), json!({"model":"missing","allowed":false}));
        assert_eq!(
            bridge
                .embedding_model(ModelAction::Import, || None)
                .unwrap(),
            Value::Null
        );
        let invalid = tmp.path().join("bad.zip");
        std::fs::write(&invalid, b"not a ZIP").unwrap();
        assert!(bridge
            .embedding_model(ModelAction::Import, || Some(invalid))
            .is_err());
        assert_eq!(status(), json!({"model":"missing","allowed":false}));
        set_local_model_download_allowed(&home, true).unwrap();
        assert_eq!(status()["allowed"], true);
        bridge
            .embedding_model(ModelAction::Revoke, || panic!())
            .unwrap();
        assert_eq!(status()["allowed"], false);
        assert!(!home.join("plugins.json").exists());
    }
}
