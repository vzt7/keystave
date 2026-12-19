//! Request a flush without holding a controller lock or blocking the UI thread.
//! Only the worker which initiated a request is allowed to destroy the window.
use super::{ShellState, MAIN_WINDOW_LABEL};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

const PREPARE: &str = "ks://prepare-window-release";
const CANCEL: &str = "ks://cancel-window-release";

struct Request {
    id: String,
    reply: Option<mpsc::Sender<bool>>,
}

#[derive(Default)]
pub(super) struct ReleaseGate {
    pending: Mutex<Option<Request>>,
}

impl ReleaseGate {
    pub(super) fn acknowledge(&self, request_id: &str, saved: bool) -> bool {
        let mut pending = self.pending.lock().unwrap_or_else(|err| err.into_inner());
        pending
            .as_mut()
            .filter(|req| req.id == request_id)
            .and_then(|req| req.reply.take())
            .is_some_and(|sender| sender.send(saved).is_ok())
    }
}

pub(super) struct ReleasePermit<R: Runtime> {
    app: AppHandle<R>,
    id: String,
    committed: bool,
}

impl<R: Runtime> ReleasePermit<R> {
    // Called off the event loop. A missing listener or unresponsive webview must
    // never turn a timeout into permission to discard an unacknowledged edit.
    pub(super) fn acquire(app: &AppHandle<R>, timeout: Duration) -> Result<Self, String> {
        let id = Uuid::new_v4().to_string();
        let (sender, receiver) = mpsc::channel();
        {
            let state = app.state::<ShellState>();
            let mut pending = state
                .release_gate
                .pending
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            if pending.is_some() {
                return Err("Window release already in progress".to_owned());
            }
            *pending = Some(Request {
                id: id.clone(),
                reply: Some(sender),
            });
        }
        let permit = Self {
            app: app.clone(),
            id,
            committed: false,
        };
        if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            window
                .emit(PREPARE, &permit.id)
                .map_err(|err| err.to_string())?;
            match receiver.recv_timeout(timeout) {
                Ok(true) => {}
                Ok(false) => return Err("An unsaved document prevented window release".to_owned()),
                Err(_) => return Err("The editor did not acknowledge window release".to_owned()),
            }
        }
        Ok(permit)
    }

    pub(super) fn request(app: &AppHandle<R>) -> Result<Self, String> {
        Self::acquire(app, Duration::from_secs(15))
    }

    pub(super) async fn request_async(app: &AppHandle<R>) -> Result<Self, String> {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || Self::request(&app))
            .await
            .map_err(|err| err.to_string())?
    }

    pub(super) fn commit(mut self) {
        self.committed = true;
    }
}

impl<R: Runtime> Drop for ReleasePermit<R> {
    fn drop(&mut self) {
        if !self.committed {
            if let Some(window) = self.app.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = window.emit(CANCEL, &self.id);
            }
        }
        self.app
            .state::<ShellState>()
            .release_gate
            .pending
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take();
    }
}
