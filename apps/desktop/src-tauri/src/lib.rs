use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, Weak};

use anyhow::{bail, Context, Result};
use keystave_core::{
    canonical_http_origin, inspect_semantic_status, load_semantic_config,
    prefetch_mcp_recall_seeds, search_semantic_seeds_detailed, sync_project_vectors,
    test_semantic_connection, ModeSchema, NodeClass, NodeMaturity, PrecomputedSemanticRecall,
    RecallRequest, SemanticConfigOverride, Vault, VaultWatcher, ViewportDimension,
};
use keystave_renderer::{WhatIfStepExtras, WorkbenchController};
use serde_json::{json, Value};

mod embedding_model;
#[cfg(test)]
mod ipc_contract_tests;
mod ipc_payloads;
pub use embedding_model::ModelAction;
mod organizer;
mod organizer_index;
pub use organizer::check_relay;
mod organizer_queue;
mod write_scope;
use write_scope::WriteOrigin;
#[cfg(test)]
mod node_edit_tests;
#[cfg(test)]
mod semantic_source_tests;
#[cfg(test)]
mod write_scope_tests;

pub const HOST_REVISIONS_CHANGED_EVENT: &str = "ks://revisions-changed";

type RevisionsListener = Arc<dyn Fn(keystave_renderer::WorkbenchRevisions) + Send + Sync>;

#[derive(Debug, Clone)]
struct BridgeReadContext {
    home_dir: PathBuf,
    active_project_id: String,
    active_branch_id: String,
    active_project_root: Option<PathBuf>,
    active_mode_id: String,
    revisions: keystave_renderer::WorkbenchRevisions,
    project_revision: keystave_core::ProjectRevision,
    read_only_newer_format: bool,
}

impl BridgeReadContext {
    fn from_controller(wb: &WorkbenchController) -> Self {
        let active_mode_id = wb
            .vault
            .as_ref()
            .map(|v| v.active_mode_id())
            .unwrap_or_else(|| "decision_os".to_string());
        let read_only_newer_format = wb
            .vault
            .as_ref()
            .is_some_and(Vault::is_read_only_newer_format);
        Self {
            home_dir: wb.home_dir.clone(),
            active_project_id: wb.active_project_id.clone(),
            active_branch_id: wb.active_branch_id.clone(),
            active_project_root: wb.active_project_root().map(Path::to_path_buf),
            active_mode_id,
            revisions: wb.revisions(),
            project_revision: wb.current_scene.project_revision,
            read_only_newer_format,
        }
    }
}

const MAX_PENDING_SEMANTIC_JOBS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SemanticSyncScope {
    Project,
    AutoSources,
}

#[derive(Debug, Clone)]
struct SemanticSyncJob {
    project_root: PathBuf,
    home_dir: PathBuf,
    override_cfg: Option<SemanticConfigOverride>,
    force_rebuild: bool,
    scope: SemanticSyncScope,
}

impl SemanticSyncJob {
    fn run(&self, cancel: &AtomicBool) -> keystave_core::Result<keystave_core::SemanticSyncStats> {
        if cancel.load(Ordering::Acquire) {
            return Ok(Default::default());
        }
        if self.scope == SemanticSyncScope::AutoSources {
            // A queued write can outlive a settings change. Check host consent and the
            // project's opt-in again before walking the source tree.
            let cfg = load_semantic_config(&self.home_dir, Some(&self.project_root));
            if !cfg.can_auto_index(&self.home_dir) || !cfg.index_sources {
                return Ok(Default::default());
            }
            let source = keystave_core::sync_source_vectors(
                &self.project_root,
                &self.home_dir,
                true,
                None,
                false,
                Some(cancel),
            )?;
            return Ok(keystave_core::SemanticSyncStats {
                cancelled: source.cancelled,
                source: Some(source),
                ..Default::default()
            });
        }
        sync_project_vectors(
            &self.project_root,
            &self.home_dir,
            self.override_cfg.as_ref(),
            self.force_rebuild,
            Some(cancel),
        )
    }
}

#[derive(Default)]
struct SemanticIndexerInner {
    worker_running: bool,
    in_progress: bool,
    active_project: Option<PathBuf>,
    active_scope: Option<SemanticSyncScope>,
    active_force_rebuild: bool,
    active_cancel: Option<Arc<AtomicBool>>,
    pending_jobs: VecDeque<SemanticSyncJob>,
    last_error_project: Option<PathBuf>,
    last_error: Option<String>,
}

#[derive(Default)]
struct SemanticIndexerState {
    inner: Mutex<SemanticIndexerInner>,
    /// Serializes `sync_project_vectors` writes between the background worker and `wait: true` calls.
    sync_io_lock: Mutex<()>,
}

/// Panic-unwind safety guard. Normal exit disarms it **inside** the same `state.inner` mutex
/// hold that checks `pending_jobs.pop_front()` so a concurrent `schedule()` can never suffer a
/// lost wakeup.
struct WorkerRunningGuard {
    state: Arc<SemanticIndexerState>,
    armed: bool,
}

impl WorkerRunningGuard {
    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for WorkerRunningGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut g = self
            .state
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        g.in_progress = false;
        g.worker_running = false;
        g.active_cancel = None;
        g.active_project = None;
        g.active_scope = None;
        g.active_force_rebuild = false;
        g.pending_jobs.clear();
    }
}

impl Drop for SemanticIndexerState {
    fn drop(&mut self) {
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(ref cancel) = guard.active_cancel {
            cancel.store(true, Ordering::Release);
        }
    }
}

impl SemanticIndexerState {
    fn canonical_project_path(path: &Path) -> PathBuf {
        keystave_core::canonical_or_logical_path(path)
    }

    fn status_for(&self, project_root: Option<&Path>) -> (bool, Option<String>) {
        let canon = project_root.map(Self::canonical_project_path);
        let target = canon.as_deref();
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let active_match = guard.in_progress && guard.active_project.as_deref() == target;
        let pending_match = target.is_some()
            && guard
                .pending_jobs
                .iter()
                .any(|j| Some(j.project_root.as_path()) == target);
        let in_progress = active_match || pending_match;
        let last_error = if guard.last_error_project.as_deref() == target {
            guard.last_error.clone()
        } else {
            None
        };
        (in_progress, last_error)
    }

    fn clear_error_for(&self, project_root: Option<&Path>) {
        let canon = project_root.map(Self::canonical_project_path);
        let target = canon.as_deref();
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if target.is_none() || guard.last_error_project.as_deref() == target {
            guard.last_error = None;
        }
    }

    fn cancel_matching(&self, matches: impl Fn(&Path) -> bool) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.active_project.as_deref().is_some_and(&matches) {
            if let Some(ref cancel) = guard.active_cancel {
                cancel.store(true, Ordering::Release);
            }
        }
        guard.pending_jobs.retain(|job| !matches(&job.project_root));
    }

    fn cancel_all(&self) {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(ref cancel) = guard.active_cancel {
            cancel.store(true, Ordering::Release);
        }
        guard.pending_jobs.clear();
    }

    fn run_sync_blocking(
        &self,
        project_root: &Path,
        home_dir: &Path,
        override_cfg: Option<&SemanticConfigOverride>,
        force_rebuild: bool,
    ) -> Result<keystave_core::SemanticSyncStats> {
        let canon = Self::canonical_project_path(project_root);
        {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.active_project.as_deref() == Some(canon.as_path()) {
                if let Some(ref cancel) = guard.active_cancel {
                    cancel.store(true, Ordering::Release);
                }
            }
            guard
                .pending_jobs
                .retain(|j| j.project_root.as_path() != canon.as_path());
        }
        let _io = self
            .sync_io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let res = sync_project_vectors(&canon, home_dir, override_cfg, force_rebuild, None);
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match &res {
            Ok(_) => {
                if guard.last_error_project.as_deref() == Some(canon.as_path()) {
                    guard.last_error = None;
                }
            }
            Err(err) => {
                guard.last_error_project = Some(canon);
                guard.last_error = Some(err.to_string());
            }
        }
        Ok(res?)
    }

    /// Schedules background vector sync for `project_root`.
    /// - When `preempt` is `true` (active project explicit Sync/Rebuild or auto-sync): prioritizes
    ///   `project_root` at the front of the queue, cancels an active job for a *different* project,
    ///   and avoids cancelling or downgrading an already-running same-project sync/rebuild on
    ///   routine incremental triggers (`!force_rebuild && override_cfg.is_none()`).
    /// - When `preempt` is `false` (secondary cross-project roots from `POST /api/mcp` recall):
    ///   appends to the bounded deduplicated queue without cancelling the currently active project.
    fn schedule(
        self: &Arc<Self>,
        project_root: PathBuf,
        home_dir: PathBuf,
        override_cfg: Option<SemanticConfigOverride>,
        force_rebuild: bool,
        preempt: bool,
    ) {
        self.schedule_scoped(
            project_root,
            home_dir,
            override_cfg,
            force_rebuild,
            preempt,
            SemanticSyncScope::Project,
        );
    }

    fn schedule_scoped(
        self: &Arc<Self>,
        project_root: PathBuf,
        home_dir: PathBuf,
        override_cfg: Option<SemanticConfigOverride>,
        force_rebuild: bool,
        preempt: bool,
        scope: SemanticSyncScope,
    ) {
        let project_root = Self::canonical_project_path(&project_root);
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let same_active =
            guard.in_progress && guard.active_project.as_deref() == Some(project_root.as_path());
        // A pending project pass already includes opted-in sources. An in-flight pass may
        // have read the old bytes, so it still needs one trailing refresh.
        if scope == SemanticSyncScope::AutoSources
            && guard
                .pending_jobs
                .iter()
                .any(|j| j.project_root == project_root)
        {
            return;
        }
        if preempt {
            let need_cancel_active = if same_active {
                (force_rebuild && !guard.active_force_rebuild) || override_cfg.is_some()
            } else {
                guard.in_progress
            };
            if need_cancel_active {
                if let Some(ref cancel) = guard.active_cancel {
                    cancel.store(true, Ordering::Release);
                }
            } else if same_active && override_cfg.is_none() {
                if force_rebuild && guard.active_force_rebuild {
                    // A full rebuild for this project with current config is already running;
                    // avoid queueing duplicate back-to-back full rebuilds (Round-5 P2-1).
                    return;
                }
                // Keep the already-running sync/rebuild alive; queue a trailing incremental pass
                // only if not already queued, preserving any queued `force_rebuild`.
                if let Some(existing) = guard
                    .pending_jobs
                    .iter_mut()
                    .find(|j| j.project_root == project_root)
                {
                    existing.scope = scope;
                    return;
                }
            }
        } else {
            // Non-preempting schedule (e.g. background cross-project catch-up or dimension-drift
            // force_rebuild): never cancel the active job, but upgrade an already-queued job to
            // `force_rebuild` if needed, and enqueue a trailing rebuild when an incremental sync is
            // currently active for the same project.
            if let Some(existing) = guard
                .pending_jobs
                .iter_mut()
                .find(|j| j.project_root == project_root)
            {
                existing.scope = scope;
                existing.force_rebuild |= force_rebuild;
                if override_cfg.is_some() {
                    existing.override_cfg = override_cfg;
                }
                return;
            }
            // A source-only worker cannot satisfy a graph catch-up request
            // from the organizer or another foreground recall.
            if same_active
                && guard.active_scope != Some(SemanticSyncScope::AutoSources)
                && (!force_rebuild || guard.active_force_rebuild)
            {
                return;
            }
        }

        let mut merged_force = force_rebuild;
        if same_active && guard.active_force_rebuild && override_cfg.is_some() {
            // Never silently downgrade an active rebuild being restarted for config update.
            merged_force = true;
        }
        let mut kept = VecDeque::with_capacity(guard.pending_jobs.len());
        while let Some(prev) = guard.pending_jobs.pop_front() {
            if prev.project_root == project_root {
                merged_force |= prev.force_rebuild;
            } else {
                kept.push_back(prev);
            }
        }
        guard.pending_jobs = kept;

        if guard.last_error_project.as_deref() == Some(project_root.as_path()) {
            guard.last_error = None;
        }
        let job = SemanticSyncJob {
            project_root,
            home_dir,
            override_cfg,
            force_rebuild: merged_force,
            scope,
        };
        if preempt {
            if guard.pending_jobs.len() >= MAX_PENDING_SEMANTIC_JOBS {
                guard.pending_jobs.pop_back();
            }
            guard.pending_jobs.push_front(job);
        } else if guard.pending_jobs.len() < MAX_PENDING_SEMANTIC_JOBS {
            guard.pending_jobs.push_back(job);
        }

        if guard.worker_running {
            return;
        }
        guard.worker_running = true;
        let state = Arc::clone(self);
        drop(guard);
        let spawned = std::thread::Builder::new()
            .name("keystave-semantic-indexer".to_string())
            .spawn(move || {
                let mut worker_guard = WorkerRunningGuard {
                    state: Arc::clone(&state),
                    armed: true,
                };
                let mut prev_outcome: Option<(
                    PathBuf,
                    Arc<AtomicBool>,
                    std::result::Result<
                        keystave_core::SemanticSyncStats,
                        keystave_core::KeystaveError,
                    >,
                )> = None;
                loop {
                    let (job, cancel) = {
                        let mut g = state
                            .inner
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        if let Some((prev_root, prev_cancel, prev_res)) = prev_outcome.take() {
                            if !prev_cancel.load(Ordering::Acquire) {
                                match prev_res {
                                    Ok(_) => {
                                        if g.last_error_project.as_deref()
                                            == Some(prev_root.as_path())
                                        {
                                            g.last_error = None;
                                        }
                                    }
                                    Err(err) => {
                                        g.last_error_project = Some(prev_root);
                                        g.last_error = Some(err.to_string());
                                    }
                                }
                            }
                        }
                        let Some(next) = g.pending_jobs.pop_front() else {
                            // Clear worker state atomically under the SAME mutex hold that
                            // checked `prev_cancel`, recorded `prev_outcome`, and observed an empty
                            // queue (prevents lost wakeup & cancel-check race).
                            g.worker_running = false;
                            g.in_progress = false;
                            g.active_cancel = None;
                            g.active_project = None;
                            g.active_scope = None;
                            g.active_force_rebuild = false;
                            worker_guard.disarm();
                            return;
                        };
                        let cancel = Arc::new(AtomicBool::new(false));
                        g.in_progress = true;
                        g.active_project = Some(next.project_root.clone());
                        g.active_scope = Some(next.scope);
                        g.active_force_rebuild = next.force_rebuild;
                        g.active_cancel = Some(Arc::clone(&cancel));
                        (next, cancel)
                    };

                    let res = {
                        let _io = state
                            .sync_io_lock
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        job.run(&cancel)
                    };
                    prev_outcome = Some((job.project_root, cancel, res));
                }
            });
        if spawned.is_err() {
            let mut g = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            g.worker_running = false;
            g.in_progress = false;
            g.active_cancel = None;
            g.active_project = None;
            g.active_scope = None;
            g.active_force_rebuild = false;
            g.pending_jobs.clear();
        }
    }
}

impl Drop for TauriHostBridge {
    fn drop(&mut self) {
        self.organizer_index.cancel();
        self.semantic_indexer.cancel_all();
    }
}

enum DispatchSource {
    Webview(Option<WriteOrigin>),
    HttpMcp,
}

/// Tauri v2 Host Bridge owning the `keystave-renderer` workbench controller and bridging the HUD's
/// IPC commands (`apps/desktop/src`) to `keystave-core`.
pub struct TauriHostBridge {
    controller: Mutex<WorkbenchController>,
    read_context: RwLock<BridgeReadContext>,
    self_weak: Mutex<Option<Weak<TauriHostBridge>>>,
    active_watcher: Mutex<Option<(PathBuf, VaultWatcher)>>,
    revisions_listener: Mutex<Option<RevisionsListener>>,
    semantic_indexer: Arc<SemanticIndexerState>,
    organizer_index: organizer_index::LocalIndex,
}

impl TauriHostBridge {
    pub fn set_revisions_listener<F>(&self, listener: F)
    where
        F: Fn(keystave_renderer::WorkbenchRevisions) + Send + Sync + 'static,
    {
        let mut slot = self
            .revisions_listener
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = Some(Arc::new(listener));
    }

    pub fn emit_revisions_changed(&self, revisions: keystave_renderer::WorkbenchRevisions) {
        let listener = self
            .revisions_listener
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(cb) = listener {
            cb(revisions);
        }
    }

    /// Watches the active project folder for Markdown edited outside Keystave and syncs each
    /// debounced batch into the controller (`WorkbenchController::sync_external_changes`);
    /// automatically re-arms whenever the active project folder changes or becomes `None`.
    pub fn watch_vault(self: &Arc<Self>) -> Result<()> {
        {
            let mut weak_slot = self
                .self_weak
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *weak_slot = Some(Arc::downgrade(self));
        }
        self.refresh_watcher()
    }

    pub fn refresh_watcher(&self) -> Result<()> {
        let weak = {
            let slot = self
                .self_weak
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            slot.clone()
        };
        let Some(bridge_weak) = weak else {
            return Ok(());
        };
        let current_root =
            self.with_controller(|wb| Ok(wb.active_project_root().map(Path::to_path_buf)))?;
        let mut guard = self
            .active_watcher
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.as_ref().map(|(p, _)| p.as_path()) == current_root.as_deref() {
            return Ok(());
        }
        *guard = None;
        if let Some(root) = current_root {
            let watcher = VaultWatcher::start(&root, move |batch| {
                let Some(bridge) = bridge_weak.upgrade() else {
                    return;
                };
                match bridge.with_controller(|wb| {
                    let before = wb.revisions();
                    organizer::refresh_external_projection(wb)?;
                    wb.sync_external_changes(&batch)?;
                    Ok((before, wb.revisions()))
                }) {
                    Ok((before, after)) if after != before => {
                        bridge.emit_revisions_changed(after);
                        if after.scene != before.scene {
                            bridge.maybe_schedule_auto_semantic_sync();
                        } else if after.files != before.files {
                            bridge.schedule_auto_index(SemanticSyncScope::AutoSources);
                        }
                    }
                    Ok(_) => {}
                    Err(err) => eprintln!("[keystave] syncing external edits failed: {err:#}"),
                }
            })?;
            *guard = Some((root, watcher));
        }
        Ok(())
    }

    /// Opens the multi-project desktop workspace rooted at `home_dir` (`~/.keystave` or
    /// `$KEYSTAVE_HOME`). When `explicit_vault` is omitted and no valid project is registered yet,
    /// starts in the empty-workspace onboarding state (`vault: None`) without creating any default
    /// vault directory.
    pub fn open_workspace(
        home_dir: PathBuf,
        explicit_vault: Option<&Path>,
        width: u32,
        height: u32,
    ) -> Result<Self> {
        let initial_vault = resolve_startup_vault_for_home(&home_dir, explicit_vault)?;
        let controller =
            WorkbenchController::new_with_home(home_dir, initial_vault, width, height)?;
        Self::from_controller(controller)
    }

    pub fn open_or_init(vault_root: impl AsRef<Path>, width: u32, height: u32) -> Result<Self> {
        let root = std::path::absolute(vault_root)?;
        let home = keystave_core::effective_ks_home_for_vault(&root);
        Self::open_workspace(home, Some(&root), width, height)
    }

    fn from_controller(mut controller: WorkbenchController) -> Result<Self> {
        if organizer::restore_history(&mut controller) {
            controller.snapshot_revisions()?;
        }
        let read_context = RwLock::new(BridgeReadContext::from_controller(&controller));
        let bridge = Self {
            controller: Mutex::new(controller),
            read_context,
            self_weak: Mutex::new(None),
            active_watcher: Mutex::new(None),
            revisions_listener: Mutex::new(None),
            semantic_indexer: Arc::new(SemanticIndexerState::default()),
            organizer_index: Default::default(),
        };
        bridge.maybe_schedule_auto_semantic_sync();
        Ok(bridge)
    }

    /// Invoked after `plugin_state_save` persists `~/.keystave/plugins.json` or
    /// `.keystave/plugin-state.json` so enabling `ext.semantic-recall` or switching models
    /// immediately triggers background vector indexing when `autoIndex` is enabled.
    pub fn notify_plugin_state_saved(&self) {
        self.semantic_indexer.cancel_all();
        self.maybe_schedule_auto_semantic_sync();
    }

    fn sync_read_context_from(&self, wb: &WorkbenchController) -> bool {
        let next = BridgeReadContext::from_controller(wb);
        let (project_changed, became_read_only) = {
            let mut slot = self
                .read_context
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let changed = slot.active_project_root != next.active_project_root;
            let upgraded = !slot.read_only_newer_format && next.read_only_newer_format;
            *slot = next.clone();
            (changed, upgraded)
        };
        if project_changed {
            self.organizer_index.cancel();
        } else if became_read_only {
            self.organizer_index.cancel_index();
        }
        if project_changed || became_read_only {
            let active = next
                .active_project_root
                .as_deref()
                .map(SemanticIndexerState::canonical_project_path);
            // A same-root upgrade must leave separate MCP catch-up jobs alone.
            self.semantic_indexer.cancel_matching(|path| {
                if Some(path) == active.as_deref() {
                    next.read_only_newer_format
                } else {
                    project_changed
                }
            });
        }
        project_changed
    }

    fn maybe_schedule_auto_semantic_sync(&self) {
        self.schedule_auto_index(SemanticSyncScope::Project);
    }

    fn schedule_auto_index(&self, scope: SemanticSyncScope) {
        let ctx = self
            .read_context
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if ctx.read_only_newer_format {
            return;
        }
        let Some(root) = ctx.active_project_root else {
            return;
        };
        let cfg = load_semantic_config(&ctx.home_dir, Some(&root));
        if cfg.can_auto_index(&ctx.home_dir)
            && (scope == SemanticSyncScope::Project || cfg.index_sources)
        {
            // Don't resurrect work for a previous project if the active vault changed while
            // reading plugin state. sync_read_context_from cancels it on a later switch.
            let current = self.read_context.read().unwrap_or_else(|p| p.into_inner());
            if current.active_project_root.as_ref() == Some(&root)
                && !current.read_only_newer_format
            {
                self.semantic_indexer
                    .schedule_scoped(root, ctx.home_dir, None, false, true, scope);
            }
        }
    }

    /// Dispatches any of the Tauri v2 IPC commands defined in `docs/standards/ipc-and-mcp-contracts.md` §3.
    pub fn dispatch_ipc_command(&self, command: &str, payload: Value) -> Result<Value> {
        self.dispatch_ipc_command_with_revisions(command, payload, None)
    }

    /// Dispatches an IPC command, optionally taking the HUD's last synced `WorkbenchRevisions`.
    /// When `known_revisions` matches `wb.revisions()` before a view-only command or read-only
    /// `agent_tool_call`, returns an `O(1)` slim payload (`"snapshot_omitted": true`) instead of
    /// building or serialising a full `WorkbenchHudSnapshot`.
    pub fn dispatch_ipc_command_with_revisions(
        &self,
        command: &str,
        payload: Value,
        known_revisions: Option<keystave_renderer::WorkbenchRevisions>,
    ) -> Result<Value> {
        let origin = WriteOrigin::parse(command, &payload)?;
        self.dispatch_ipc_inner(
            command,
            payload,
            known_revisions,
            DispatchSource::Webview(origin),
        )
    }

    /// Only the authenticated HTTP listener calls this method. No webview field
    /// (including agent_name) can select the external, multi-project transport.
    pub fn dispatch_http_mcp_rpc(&self, rpc: Value) -> Result<Value> {
        self.dispatch_ipc_inner(
            "dispatch_builtin_mcp_rpc",
            json!({ "rpc": rpc }),
            None,
            DispatchSource::HttpMcp,
        )
    }

    fn dispatch_ipc_inner(
        &self,
        command: &str,
        payload: Value,
        known_revisions: Option<keystave_renderer::WorkbenchRevisions>,
        source: DispatchSource,
    ) -> Result<Value> {
        let result = self.dispatch_checked(command, payload, known_revisions, source);
        #[cfg(test)]
        if let Ok(ref reply) = result {
            ipc_contract_tests::assert_reply(command, reply);
        }
        if matches!(
            command,
            "open_or_init_project_directory"
                | "switch_project"
                | "relocate_project_directory"
                | "remove_project_from_registry"
                | "dispatch_builtin_mcp_rpc"
                | "snapshot_state"
                | "snapshot_revisions"
        ) {
            if let Err(err) = self.refresh_watcher() {
                eprintln!("[keystave] refreshing vault watcher failed: {err:#}");
            }
        }
        result
    }

    fn dispatch_checked(
        &self,
        command: &str,
        mut payload: Value,
        known_revisions: Option<keystave_renderer::WorkbenchRevisions>,
        source: DispatchSource,
    ) -> Result<Value> {
        let origin = match &source {
            DispatchSource::Webview(origin) => origin.as_ref(),
            DispatchSource::HttpMcp => None,
        };
        let known_revisions = known_revisions.or_else(|| {
            payload
                .get("_known_revisions")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
        });
        if let Some(fast_result) =
            self.try_dispatch_lock_free(command, &payload, known_revisions, origin)
        {
            return fast_result;
        }
        if command == "organizer" && matches!(payload["action"].as_str(), Some("poll" | "enqueue"))
        {
            let p: ipc_payloads::OrganizerPayload = ipc_payloads::parse_payload(command, payload)?;
            let origin = origin.context("Missing organizer origin")?;
            let mut response = if p.action == "enqueue" {
                organizer::enqueue(self, origin, p)?
            } else {
                organizer::poll(self, origin, p)?
            };
            self.organizer_index
                .download
                .report(&mut response["result"]);
            return Ok(response);
        }
        // Pre-fetch semantic recall seeds for `POST /api/mcp` `keystave_recall` completely off
        // `WorkbenchController`'s mutex so slow Ollama/OpenAI HTTP calls never freeze desktop IPC.
        // Always pass `Some(...)` (defaulting to an empty precomputed map when disabled/empty) so
        // the locked desktop MCP path can NEVER fall back to synchronous HTTP under `controller.lock()`.
        let precomputed_semantic: Option<PrecomputedSemanticRecall> =
            if command == "dispatch_builtin_mcp_rpc" {
                let ctx = self
                    .read_context
                    .read()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone();
                let rpc_ref = payload.get("rpc").unwrap_or(&payload);
                let (pre, needs_bg_roots) = prefetch_mcp_recall_seeds(
                    &ctx.home_dir,
                    ctx.active_project_root.as_deref(),
                    rpc_ref,
                );
                for (bg_root, needs_force) in needs_bg_roots {
                    self.semantic_indexer.schedule(
                        bg_root,
                        ctx.home_dir.clone(),
                        None,
                        needs_force,
                        false,
                    );
                }
                Some(pre.unwrap_or_default())
            } else {
                None
            };
        let agent_source_hits = if command == "agent_tool_call" {
            let ctx = self
                .read_context
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone();
            prefetch_agent_source_hits(&ctx, &payload)
        } else {
            None
        };
        let mut wb = self
            .controller
            .lock()
            .map_err(|_| anyhow::anyhow!("WorkbenchController mutex poisoned"))?;
        if let Some(origin) = origin {
            origin.check(&wb)?;
            if command == "dispatch_builtin_mcp_rpc"
                && wb.mcp_project_scope != "all"
                && wb.mcp_project_scope != wb.active_project_id
            {
                bail!("The MCP scope is pinned to another project");
            }
        }
        let before_revisions = wb.revisions();
        let before_files = wb.current_scene.project_revision.files;
        let polled_project = matches!(command, "snapshot_state" | "snapshot_revisions")
            .then(|| wb.active_project_id.clone());
        let retry_model = command == "organizer" && payload["action"] == "retry";
        let reset_index = command == "organizer"
            && matches!(payload["action"].as_str(), Some("configure" | "pause"));
        let mut outcome = match source {
            DispatchSource::HttpMcp => wb
                .dispatch_http_mcp_rpc_with_refresh(
                    payload["rpc"].take(),
                    precomputed_semantic.as_ref(),
                    organizer::refresh_external_projection,
                )
                .map(|reply| json!({ "rpc_response": reply })),
            DispatchSource::Webview(_) => Self::dispatch_ipc_locked(
                &mut wb,
                command,
                payload,
                known_revisions,
                precomputed_semantic.as_ref(),
                origin.is_some(),
            ),
        };
        // A tray switch can arrive through a revision poll. A rebuild
        // discards the same derived bindings as mounting a new project.
        let remounted = polled_project.is_some_and(|p| p != wb.active_project_id)
            || matches!(
                command,
                "open_or_init_project_directory"
                    | "switch_project"
                    | "relocate_project_directory"
                    | "remove_project_from_registry"
                    | "rebuild_active_vault_index"
            );
        if let Ok(response) = &mut outcome {
            if remounted
                && before_revisions.scene != wb.revisions().scene
                && organizer::restore_history(&mut wb)
            {
                if command == "snapshot_revisions" {
                    *response = serde_json::to_value(wb.snapshot_revisions()?)?;
                } else if let Value::Object(snapshot) = response {
                    // Keep the just-built file inventory. Only the graph changed.
                    let known = wb.revisions();
                    if let Value::Object(mut delta) = wb.snapshot_state_delta(Some(known))? {
                        delta.remove("files_omitted");
                        snapshot.extend(delta);
                    }
                }
            }
        }
        if command == "organizer" {
            if let Ok(response) = &mut outcome {
                let result = &mut response["result"];
                let download = &self.organizer_index.download;
                let local = result["enabled"] == true && result["retrieval"] == "local";
                if reset_index {
                    // A new folder selection changes the project index, but
                    // must not restart an in-flight download of the same bytes.
                    self.organizer_index.cancel_index();
                    if !local {
                        download.cancel();
                    }
                }
                if local {
                    if retry_model {
                        download.retry();
                    }
                    if reset_index || retry_model {
                        download.advance(&wb.home_dir, false);
                    }
                    download.report(result);
                }
            }
        }
        let project_changed = self.sync_read_context_from(&wb);
        let after_revisions = wb.revisions();
        // Merely opening a tab bumps the HUD's files revision too. Most actual writes
        // advance the vault generation, except filesystem-only imports and trash.
        let source_changed = before_files != wb.current_scene.project_revision.files
            || (before_revisions.files != after_revisions.files
                && matches!(
                    command,
                    "trash_vault_entry" | "import_external_paths_to_source_dir"
                ));
        drop(wb);
        if let (Ok(ref mut value), Some(source_hits)) = (&mut outcome, agent_source_hits) {
            attach_agent_source_hits(value, source_hits);
        }
        if project_changed || after_revisions.scene != before_revisions.scene {
            self.maybe_schedule_auto_semantic_sync();
        } else if source_changed {
            self.schedule_auto_index(SemanticSyncScope::AutoSources);
        }
        if let (Ok(ref mut val), Some(known)) = (&mut outcome, known_revisions) {
            compact_snapshot_for_known_revisions(val, known, after_revisions);
        }
        outcome
    }

    fn dispatch_ipc_locked(
        wb: &mut WorkbenchController,
        command: &str,
        payload: Value,
        known_revisions: Option<keystave_renderer::WorkbenchRevisions>,
        precomputed_semantic: Option<&PrecomputedSemanticRecall>,
        pin_mcp_write: bool,
    ) -> Result<Value> {
        // Leave project switching and explicit recovery available on errors.
        // The organizer authenticates its own queue, including poll/enqueue.
        if !matches!(
            command,
            "switch_project"
                | "inspect_project_directory"
                | "open_or_init_project_directory"
                | "relocate_project_directory"
                | "remove_project_from_registry"
                | "rebuild_active_vault_index"
                | "organizer"
        ) {
            organizer::refresh_external_projection(wb)?;
        }
        // Refresh may have replaced the writable scene with a read-only one.
        // Only a client already holding that baseline can reuse its snapshot.
        let before_revisions = wb.revisions();
        let can_omit = |wb: &WorkbenchController| -> Result<bool> {
            Ok(known_revisions == Some(before_revisions)
                && wb
                    .vault
                    .as_ref()
                    .map(|v| v.db().project_revision())
                    .transpose()?
                    .is_none_or(|revision| revision == wb.current_scene.project_revision))
        };

        match command {
            "set_viewport_dimension" => {
                let p: ipc_payloads::SetViewportDimensionPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let dim_str = p.dimension.as_str();
                let dim = match dim_str {
                    "2d" => ViewportDimension::D2,
                    "2.5d" => ViewportDimension::D2_5,
                    "3d" => ViewportDimension::D3,
                    other => bail!("Unsupported viewport dimension: {other}"),
                };
                let frame = wb.set_viewport_dimension(dim)?;
                if can_omit(wb)? {
                    Ok(wb.slim_view_snapshot())
                } else {
                    Ok(serde_json::to_value(frame)?)
                }
            }
            "set_camera_orbit" => {
                let p: ipc_payloads::SetCameraOrbitPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let yaw = p.yaw.unwrap_or(-0.14);
                let pitch = p.pitch.unwrap_or(0.72);
                let frame = wb.set_camera_orbit(yaw, pitch)?;
                if can_omit(wb)? {
                    Ok(wb.slim_view_snapshot())
                } else {
                    Ok(serde_json::to_value(frame)?)
                }
            }
            "set_scrubber_timestamp" => {
                let p: ipc_payloads::SetScrubberTimestampPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let frame = wb.set_scrubber_timestamp(p.timestamp)?;
                if can_omit(wb)? {
                    Ok(wb.slim_view_snapshot())
                } else {
                    Ok(serde_json::to_value(frame)?)
                }
            }
            "highlight_entity_thread" => {
                let p: ipc_payloads::HighlightEntityThreadPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let frame = wb.highlight_entity_thread(p.entity_name)?;
                if can_omit(wb)? {
                    Ok(wb.slim_view_snapshot())
                } else {
                    Ok(serde_json::to_value(frame)?)
                }
            }
            "set_visual_theme" => {
                let p: ipc_payloads::SetVisualThemePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let theme_id = p.theme_id.as_str();
                let res = wb.set_visual_theme(theme_id)?;
                if can_omit(wb)? {
                    Ok(wb.slim_view_snapshot())
                } else {
                    Ok(serde_json::to_value(res)?)
                }
            }
            "save_canvas_theme" => {
                let p: ipc_payloads::SaveCanvasThemePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let draft = p.theme;
                let res = wb.save_canvas_theme(&draft)?;
                Ok(serde_json::to_value(res)?)
            }
            "delete_canvas_theme" => {
                let p: ipc_payloads::DeleteCanvasThemePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let theme_id = p.theme_id.as_str();
                let res = wb.delete_canvas_theme(theme_id)?;
                Ok(serde_json::to_value(res)?)
            }
            "rename_canvas_theme" => {
                let p: ipc_payloads::RenameCanvasThemePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let theme_id = p.theme_id.as_str();
                let new_id = p.new_id.as_str();
                let res = wb.rename_canvas_theme(theme_id, new_id, p.name)?;
                Ok(serde_json::to_value(res)?)
            }
            "set_active_branch" => {
                let p: ipc_payloads::SetActiveBranchPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let branch_id = p.branch_id.unwrap_or_else(|| "main".to_string());
                let show_overlay = p.show_what_if_overlay.unwrap_or(true);
                let frame = wb.set_active_branch(branch_id, show_overlay)?;
                Ok(serde_json::to_value(frame)?)
            }
            "capture_note" => {
                let p: ipc_payloads::CaptureNotePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                organizer::capture(wb, &p.raw_text, known_revisions)
            }
            "organizer" => {
                let p = ipc_payloads::parse_payload(command, payload)?;
                organizer::dispatch(wb, p, known_revisions)
            }
            "submit_cmd_k_dump" => {
                let p: ipc_payloads::SubmitCmdKDumpPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                check_write_context(wb, p.expected_project_id, p.expected_branch_id)?;
                let raw_text = p.raw_text.as_str();
                let res = wb.submit_cmd_k_dump(p.case_id, raw_text)?;
                // Preserve native capture telemetry alongside the write's own IDs.
                let mut reply = serde_json::to_value(res)?;
                reply["upsert"]["project_id"] = json!(wb.active_project_id);
                reply["upsert"]["branch_id"] = json!("main");
                reply["snapshot"] = wb.snapshot_state_delta(known_revisions)?;
                Ok(reply)
            }
            "undo_last_mutation" => {
                let p: ipc_payloads::UndoLastMutationPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let res = wb.undo_with_origin(p.mutation_id, p.via_agent.unwrap_or_default())?;
                if let Ok(mut queue) = organizer::open(wb, None) {
                    queue.follow_undo(wb, &res.undo.mutation_id)?;
                }
                Ok(serde_json::to_value(res)?)
            }
            "clear_mutation_log" => {
                let p: ipc_payloads::ClearMutationLogPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                wb.require_project_scope(&p.project_id, &p.project_root, &p.branch_id)?;
                let snap = wb.clear_mutation_log()?;
                Ok(serde_json::to_value(snap)?)
            }
            "open_markdown_file" => {
                let p: ipc_payloads::OpenMarkdownFilePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                wb.open_markdown_file_delta(&p.rel_path, known_revisions)
            }
            "save_markdown_file" => {
                let p: ipc_payloads::SaveMarkdownFilePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let snap = wb.save_editor_document(
                    &p.project_id,
                    &p.project_root,
                    &p.branch_id,
                    &p.rel_path,
                    &p.expected_content,
                    &p.content,
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "upsert_structured_node" => {
                // Inspect presence before Serde fills in empty lists. Omitting
                // metadata on a content-only edit must keep the authored values.
                let node = &payload["node"];
                let mut edit = keystave_core::NodeEdit {
                    clear_event_time: node.get("event_time").is_some_and(Value::is_null),
                    replace_entities: node.get("entities").is_some(),
                    replace_sources: node.get("sources").is_some(),
                    ..Default::default()
                };
                let p: ipc_payloads::UpsertStructuredNodePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                edit.require_existing = p.create_only == Some(false);
                edit.expected_content = p.expected_content;
                edit.expected_kind = p.expected_kind;
                for edge in p.remove_edges.unwrap_or_default() {
                    let (relation, target) =
                        edge.split_once(':').context("Invalid edge to remove")?;
                    let relation = keystave_core::EdgeRelation::from_label(relation)
                        .context("Invalid relation to remove")?;
                    edit.remove_edges.push((relation, target.to_string()));
                }
                let case_id = p.case_id.as_deref().unwrap_or("");
                let (snapshot, node_id) = wb.upsert_structured_node(
                    case_id,
                    p.branch_id,
                    p.node,
                    p.section_heading,
                    (!p.create_only.unwrap_or(false)).then_some(edit),
                    p.generation_id,
                )?;
                Ok(json!({ "snapshot": snapshot, "result": { "node_id": node_id } }))
            }
            "delete_structured_node" => {
                let p: ipc_payloads::DeleteStructuredNodePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let case_id = p.case_id.as_str();
                let node_id = p.node_id.as_str();
                let snap = wb.delete_structured_node(
                    case_id,
                    node_id,
                    p.branch_id,
                    p.generation_id.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "promote_node_to_principle" => {
                let p: ipc_payloads::PromoteNodeToPrinciplePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let case_id = p.case_id.as_str();
                let node_id = p.node_id.as_str();
                let snap = wb.promote_node_to_principle(case_id, node_id, p.principles_file)?;
                Ok(serde_json::to_value(snap)?)
            }
            "list_mode_library" => {
                let (modes, active_mode_id) = wb.list_mode_library();
                Ok(json!({
                    "snapshot_omitted": true,
                    "revisions": wb.revisions(),
                    "result": {
                        "modes": modes,
                        "active_mode_id": active_mode_id,
                    },
                }))
            }
            "validate_mode_draft" => {
                let p: ipc_payloads::ValidateModeDraftPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let yaml = p.yaml.as_str();
                let res = wb.validate_mode_draft(yaml);
                Ok(json!({
                    "snapshot_omitted": true,
                    "revisions": wb.revisions(),
                    "result": res,
                }))
            }
            "save_mode_to_library" => {
                let p: ipc_payloads::SaveModeToLibraryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let yaml = p.yaml.as_str();
                let (entry, modes) = wb.save_mode_to_library(yaml)?;
                Ok(json!({
                    "snapshot_omitted": true,
                    "revisions": wb.revisions(),
                    "result": {
                        "entry": entry,
                        "modes": modes,
                    },
                }))
            }
            "delete_mode_from_library" => {
                let p: ipc_payloads::DeleteModeFromLibraryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let mode_id = p.mode_id.as_str();
                let modes = wb.delete_mode_from_library(mode_id)?;
                Ok(json!({
                    "snapshot_omitted": true,
                    "revisions": wb.revisions(),
                    "result": {
                        "deleted_mode_id": mode_id,
                        "modes": modes,
                    },
                }))
            }
            "preview_mode_change" => {
                let p: ipc_payloads::PreviewModeChangePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let mode_id = p.mode_id.as_deref().unwrap_or("");
                let res = wb.preview_mode_change(mode_id, p.yaml.as_deref())?;
                Ok(json!({
                    "snapshot_omitted": true,
                    "revisions": wb.revisions(),
                    "result": res,
                }))
            }
            "apply_mode_to_project" => {
                let p: ipc_payloads::ApplyModeToProjectPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let mode_id = p.mode_id.as_str();
                let snap = wb.apply_mode_to_project(mode_id, p.yaml.as_deref())?;
                Ok(serde_json::to_value(snap)?)
            }
            "classify_unclassified_kind" => {
                let p: ipc_payloads::ClassifyUnclassifiedKindPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let kind = p.kind.as_str();
                let target_class = p.target_class.as_str();
                let snap = wb.classify_unclassified_kind(
                    kind,
                    target_class,
                    p.alias_to_kind.as_deref(),
                    p.label_zh.as_deref(),
                    p.label_en.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "create_markdown_file" => {
                let p: ipc_payloads::CreateMarkdownFilePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                wb.require_project_scope(&p.project_id, &p.project_root, &p.branch_id)?;
                let case_id = p.case_id.as_str();
                let title = p.title.as_deref().unwrap_or(case_id);
                let (snapshot, result) = wb.create_markdown_file_with_receipt(case_id, title)?;
                Ok(json!({"snapshot": snapshot, "result": result}))
            }
            "switch_project" => {
                let p: ipc_payloads::SwitchProjectPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let project_id = p.project_id.as_str();
                let snap =
                    wb.switch_selected_project(project_id, p.inspection_revision.as_deref())?;
                Ok(serde_json::to_value(snap)?)
            }
            "inspect_project_directory" => {
                let p: ipc_payloads::InspectProjectDirectoryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let path_str = p.path.as_str();
                let inspection = wb.inspect_project_directory(Path::new(path_str))?;
                let snap = wb.snapshot_state()?;
                Ok(json!({
                    "result": inspection,
                    "snapshot": snap,
                }))
            }
            "open_or_init_project_directory" => {
                let p: ipc_payloads::OpenOrInitProjectDirectoryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let path_str = p.path.as_str();
                keystave_core::projects::reopen::verify_inspection(
                    Path::new(path_str),
                    p.inspection_revision.as_deref(),
                )?;
                let snap = wb.open_or_init_project_directory(
                    Path::new(path_str),
                    p.name.as_deref(),
                    p.mode.as_deref(),
                    p.description.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "relocate_project_directory" => {
                let p: ipc_payloads::RelocateProjectDirectoryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let project_id = p.project_id.as_str();
                let new_path = p.new_path.as_str();
                let snap = wb.relocate_selected_project(
                    project_id,
                    Path::new(new_path),
                    p.reopen.unwrap_or(false),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "remove_project_from_registry" => {
                let p: ipc_payloads::RemoveProjectFromRegistryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let project_id = p.project_id.as_str();
                let snap = wb.remove_project_from_registry(project_id)?;
                Ok(serde_json::to_value(snap)?)
            }
            "distill_principle" => {
                let p: ipc_payloads::DistillPrinciplePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                check_write_context(wb, p.expected_project_id, p.expected_branch_id)?;
                let title = p.title.as_deref().unwrap_or("经验原则沉淀");
                let content = p.content.as_str();
                let tags = p.tags.unwrap_or_default();
                let derived_from = p.derived_from.unwrap_or_default();
                let project = wb.active_project_id.clone();
                let (snapshot, receipt) = wb.distill_principle_with_result(
                    p.principle_id,
                    title,
                    content,
                    tags,
                    derived_from,
                )?;
                let mut result = serde_json::to_value(receipt)?;
                result["project_id"] = json!(project);
                result["branch_id"] = json!("main");
                Ok(json!({ "snapshot": snapshot, "result": result }))
            }
            "create_what_if_branch" => {
                let p: ipc_payloads::CreateWhatIfBranchPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                check_write_context(wb, p.expected_project_id, p.expected_branch_id)?;
                let branch_slug = p.branch_slug.as_deref().unwrap_or("");
                let title = p
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("平行推演方案");
                let hypothesis = p
                    .hypothesis
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("假设推演前提");
                let decision_content = p
                    .decision_content
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let project = wb.active_project_id.clone();
                let (snapshot, receipt) = wb.create_what_if_branch_with_result(
                    branch_slug,
                    p.case_id,
                    p.pivot_node_id,
                    title,
                    hypothesis,
                    decision_content,
                    p.initial_relation.as_deref(),
                )?;
                let mut result = serde_json::to_value(receipt)?;
                result["project_id"] = json!(project);
                Ok(json!({ "snapshot": snapshot, "result": result }))
            }
            "promote_what_if_branch" => {
                let p: ipc_payloads::PromoteWhatIfBranchPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let branch_id = ipc_payloads::require_branch_id(
                    p.branch_id.as_deref(),
                    p.branch_slug.as_deref(),
                )?;
                let snap = wb.promote_with_origin(
                    keystave_core::WhatIfTarget {
                        branch_id,
                        generation_id: p.generation_id.as_deref(),
                    },
                    p.case_id,
                    p.via_agent.unwrap_or_default(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "discard_what_if_branch" => {
                let p: ipc_payloads::DiscardWhatIfBranchPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let branch_id = ipc_payloads::require_branch_id(
                    p.branch_id.as_deref(),
                    p.branch_slug.as_deref(),
                )?;
                let snap = wb.discard_what_if_branch(keystave_core::WhatIfTarget {
                    branch_id,
                    generation_id: p.generation_id.as_deref(),
                })?;
                Ok(serde_json::to_value(snap)?)
            }
            "update_what_if_branch_meta" => {
                let p: ipc_payloads::UpdateWhatIfBranchMetaPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let branch_id = ipc_payloads::require_branch_id(
                    p.branch_id.as_deref(),
                    p.branch_slug.as_deref(),
                )?;
                let snap = wb.update_what_if_branch_meta(
                    keystave_core::WhatIfTarget {
                        branch_id,
                        generation_id: p.generation_id.as_deref(),
                    },
                    p.title.as_deref(),
                    p.hypothesis.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "clone_what_if_branch" => {
                let p: ipc_payloads::CloneWhatIfBranchPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let source_branch_id = p.source_branch_id.as_str();
                let snap = wb.clone_what_if_branch(
                    keystave_core::WhatIfTarget {
                        branch_id: source_branch_id,
                        generation_id: p.generation_id.as_deref(),
                    },
                    p.branch_slug.as_deref(),
                    p.title.as_deref(),
                    p.hypothesis.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "upsert_what_if_nodes" => {
                let p: ipc_payloads::UpsertWhatIfNodesPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let (snapshot, receipt) =
                    wb.upsert_what_if_steps(p.branch_id, &p.generation_id, p.case_id, p.nodes)?;
                Ok(json!({ "snapshot": snapshot, "result": receipt }))
            }
            "upsert_what_if_node" => {
                let p: ipc_payloads::UpsertWhatIfNodePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let branch_id = ipc_payloads::require_branch_id(
                    p.branch_id.as_deref(),
                    p.branch_slug.as_deref(),
                )?;
                let kind = p.kind.as_deref().unwrap_or_default();
                let content = p.content.as_deref().unwrap_or("补充推演步骤");
                let target_node_id = p.target_node_id.as_deref().unwrap_or("");
                let relation = p.relation.as_deref().unwrap_or("causes");
                let extras = WhatIfStepExtras {
                    generation_id: p.generation_id,
                    require_existing: p.require_existing.unwrap_or_default(),
                    expected_content: p.expected_content,
                    expected_kind: p.expected_kind,
                    maturity: p
                        .maturity
                        .as_deref()
                        .map(|raw| {
                            NodeMaturity::parse_opt(raw).context("Invalid what-if step maturity")
                        })
                        .transpose()?,
                    previous_target_node_id: p.previous_target_node_id,
                    previous_relation: p.previous_relation,
                    entities: p.entities,
                    sources: p.sources,
                    causes: p.causes.unwrap_or_default(),
                    supports: p.supports.unwrap_or_default(),
                    depends_on: p.depends_on.unwrap_or_default(),
                    links: p.links.unwrap_or_default(),
                    falsifies: p.falsifies.unwrap_or_default(),
                    supersedes: p.supersedes.unwrap_or_default(),
                };
                let (snapshot, node_id) = wb.upsert_what_if_step(
                    branch_id,
                    p.case_id,
                    p.node_id,
                    kind,
                    content,
                    target_node_id,
                    relation,
                    p.event_time,
                    extras,
                )?;
                Ok(json!({ "snapshot": snapshot, "result": { "node_id": node_id } }))
            }
            "delete_what_if_node" => {
                let p: ipc_payloads::DeleteWhatIfNodePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let branch_id = ipc_payloads::require_branch_id(
                    p.branch_id.as_deref(),
                    p.branch_slug.as_deref(),
                )?;
                let node_id = p.node_id.as_str();
                let snap = wb.delete_what_if_node(
                    keystave_core::WhatIfTarget {
                        branch_id,
                        generation_id: p.generation_id.as_deref(),
                    },
                    node_id,
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "revalidate_stale_node" => {
                let p: ipc_payloads::RevalidateStaleNodePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let case_id = p.case_id.as_str();
                let node_id = p.node_id.as_str();
                let snap = wb.revalidate_stale_node(
                    case_id,
                    node_id,
                    p.branch_id,
                    p.revalidated_at,
                    p.generation_id.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "invalidate_node" => {
                let p: ipc_payloads::InvalidateNodePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let case_id = p.case_id.as_str();
                let target_node_id = p.target_node_id.as_str();
                let falsified_by_node_id = p.falsified_by_node_id.filter(|s| !s.trim().is_empty());
                let invalidated_at = p.invalidated_at.filter(|s| !s.trim().is_empty());
                let snap = wb.invalidate_node_from_hud(
                    case_id,
                    target_node_id,
                    falsified_by_node_id,
                    invalidated_at,
                    p.branch_id,
                    p.generation_id.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "create_source_file" => {
                let p: ipc_payloads::CreateSourceFilePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                wb.require_project_scope(&p.project_id, &p.project_root, &p.branch_id)?;
                let source_id = p.source_id.as_deref().unwrap_or("source-note");
                let title = p.title.as_deref().unwrap_or("随写与来源手稿");
                let parent_dir = p
                    .parent_dir
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let (snapshot, result) = wb.create_source_file_in_dir_with_receipt(
                    source_id,
                    title,
                    p.content,
                    p.linked_case_id,
                    parent_dir,
                )?;
                Ok(json!({"snapshot": snapshot, "result": result}))
            }
            "create_source_directory" => {
                let p: ipc_payloads::CreateSourceDirectoryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let rel_dir = p.rel_dir.as_str();
                let snap = wb.create_source_directory(rel_dir)?;
                Ok(serde_json::to_value(snap)?)
            }
            "move_source_entry" => {
                let p: ipc_payloads::MoveSourceEntryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let capture = p.rename_capture == Some(true);
                let (from_rel, to_rel) = p.resolve_paths()?;
                if capture {
                    return organizer::open(wb, None)?.rename_capture(wb, &from_rel, &to_rel);
                }
                let (snap, updated_citations) =
                    wb.move_source_entry_with_count(&from_rel, &to_rel)?;
                Ok(json!({
                    "snapshot": snap,
                    "result": {
                        "updated_citations": updated_citations,
                    },
                }))
            }
            "trash_vault_entry" => {
                let p: ipc_payloads::TrashVaultEntryPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                wb.require_project_scope(&p.project_id, &p.project_root, &p.branch_id)?;
                let rel_path = p.rel_path.as_str();
                let snap = wb.trash_vault_entry(rel_path)?;
                Ok(serde_json::to_value(snap)?)
            }
            "import_external_paths_to_source_dir" => {
                let p: ipc_payloads::ImportExternalPathsToSourceDirPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let external_paths = p.external_paths;
                let target_dir = p.target_dir.as_deref().unwrap_or("");
                let (snapshot, count) =
                    wb.import_external_paths_with_count(&external_paths, target_dir)?;
                Ok(json!({ "snapshot": snapshot, "result": { "imported_count": count } }))
            }
            "extract_from_source_to_case" => {
                let p: ipc_payloads::ExtractFromSourceToCasePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                if p.project_id != wb.active_project_id || p.branch_id != wb.active_branch_id {
                    bail!("The active project or branch changed before source extraction");
                }
                let snap = wb.extract_from_source_to_case(
                    p.source_path,
                    p.case_id,
                    p.raw_excerpt,
                    p.line_range,
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "configure_byok_provider" => {
                let p: ipc_payloads::ConfigureByokProviderPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let scope = p.scope.as_deref().unwrap_or("global");
                let override_global = p.override_global.unwrap_or(false);
                let enabled = p.enabled.unwrap_or(true);
                let provider = p.provider.as_deref().unwrap_or("ollama");
                let model = p.model.as_deref().unwrap_or("");
                let models = p.models.unwrap_or_else(|| vec![model.to_string()]);
                let base_url = p.base_url.as_deref().unwrap_or("http://127.0.0.1:11434/v1");
                let snap = wb.configure_byok_provider(
                    scope,
                    override_global,
                    enabled,
                    provider,
                    model,
                    models,
                    base_url,
                    p.api_key.as_deref(),
                    p.api_key_env.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "set_app_runtime_mode" => {
                let p: ipc_payloads::SetAppRuntimeModePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let mode = p.mode.as_str();
                let snap = wb.set_app_runtime_mode(mode)?;
                Ok(serde_json::to_value(snap)?)
            }
            "wake_workbench_from_tray" => {
                let snap = wb.wake_workbench_from_tray()?;
                Ok(serde_json::to_value(snap)?)
            }
            "enter_lightweight_mcp_mode" => {
                let snap = wb.enter_lightweight_mcp_mode()?;
                Ok(serde_json::to_value(snap)?)
            }
            "set_close_to_tray_enabled" => {
                let p: ipc_payloads::SetCloseToTrayEnabledPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let snap = wb.set_close_to_tray_enabled(p.enabled)?;
                Ok(serde_json::to_value(snap)?)
            }
            "set_active_project_mode" => {
                let p: ipc_payloads::SetActiveProjectModePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let mode = p.mode.as_str();
                let snap = wb.set_active_project_mode(mode)?;
                Ok(serde_json::to_value(snap)?)
            }
            "project_mode_schema" => {
                let schema = wb.active_mode_schema();
                Ok(serde_json::to_value(schema)?)
            }
            "rebuild_active_vault_index" => {
                let snap = wb.rebuild_active_vault_index()?;
                Ok(serde_json::to_value(snap)?)
            }
            "set_mcp_project_scope" => {
                let p: ipc_payloads::SetMcpProjectScopePayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let scope = p.scope.as_str();
                let snap = wb.set_mcp_project_scope(scope)?;
                Ok(serde_json::to_value(snap)?)
            }
            "configure_system_tray_display" => {
                let p: ipc_payloads::ConfigureSystemTrayDisplayPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let snap = wb.configure_system_tray_display(
                    p.icon_status_mode.as_deref(),
                    p.menu_show_status,
                    p.mcp_project_scope.as_deref(),
                )?;
                Ok(serde_json::to_value(snap)?)
            }
            "set_mcp_permission" => {
                let p: ipc_payloads::SetMcpPermissionPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let level = p.level.as_str();
                let snap = wb.set_mcp_permission(level)?;
                Ok(serde_json::to_value(snap)?)
            }
            "set_agent_permission" => {
                let p: ipc_payloads::SetAgentPermissionPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let level = p.level.as_str();
                let snap = wb.set_agent_permission(level)?;
                Ok(serde_json::to_value(snap)?)
            }
            "agent_tool_call" => {
                let p: ipc_payloads::AgentToolCallPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                wb.require_project_scope(&p.project_id, &p.project_root, &wb.active_branch_id)?;
                let tool = p.tool.as_str();
                let arguments = p.arguments.unwrap_or_else(|| json!({}));
                let known = can_omit(wb)?.then_some(before_revisions);
                let res = wb.agent_tool_call_with_known_revisions(tool, arguments, known)?;
                Ok(res)
            }
            "dispatch_builtin_mcp_rpc" => {
                let raw_payload = payload.clone();
                let p: ipc_payloads::DispatchBuiltinMcpRpcPayload =
                    ipc_payloads::parse_payload(command, payload)?;
                let rpc_payload = p.rpc.unwrap_or(raw_payload);
                let res = wb.dispatch_builtin_mcp_rpc_with_semantic(
                    rpc_payload,
                    p.agent_name,
                    precomputed_semantic,
                    pin_mcp_write,
                )?;
                Ok(serde_json::to_value(res)?)
            }
            "snapshot_state" => wb.snapshot_state_delta(known_revisions),
            "snapshot_revisions" => {
                let rev = wb.snapshot_revisions()?;
                Ok(serde_json::to_value(rev)?)
            }
            "semantic_recall_status" => {
                bail!("Command `semantic_recall_status` runs strictly on the lock-free host path")
            }
            "semantic_recall_set_api_key" => {
                bail!("Command `semantic_recall_set_api_key` runs strictly on the lock-free host path")
            }
            "semantic_recall_test" => {
                bail!("Command `semantic_recall_test` runs strictly on the lock-free host path")
            }
            "semantic_recall_sync" => {
                bail!("Command `semantic_recall_sync` runs strictly on the lock-free host path")
            }
            "semantic_recall_seeds" => {
                bail!("Command `semantic_recall_seeds` runs strictly on the lock-free host path")
            }
            other => bail!("Unknown IPC command: {other}"),
        }
    }

    fn try_dispatch_lock_free(
        &self,
        command: &str,
        payload: &Value,
        known_revisions: Option<keystave_renderer::WorkbenchRevisions>,
        origin: Option<&WriteOrigin>,
    ) -> Option<Result<Value>> {
        // Assistant writes always validate against the controller under its mutex.
        if command == "agent_tool_call" && origin.is_some() {
            return None;
        }
        if !matches!(
            command,
            "semantic_recall_status"
                | "semantic_recall_set_api_key"
                | "semantic_recall_test"
                | "semantic_recall_sync"
                | "semantic_recall_seeds"
                | "validate_mode_draft"
                | "list_mode_library"
                | "agent_tool_call"
        ) {
            return None;
        }
        let ctx = self
            .read_context
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(origin) = origin {
            if let Err(err) = origin.check_context(&ctx) {
                return Some(Err(err));
            }
        }
        if command == "semantic_recall_status" {
            let res = (|| -> Result<Value> {
                let p: ipc_payloads::SemanticRecallStatusPayload =
                    ipc_payloads::parse_payload(command, payload.clone())?;
                let (in_progress, last_error) = self
                    .semantic_indexer
                    .status_for(ctx.active_project_root.as_deref());
                let status = inspect_semantic_status(
                    ctx.active_project_root.as_deref(),
                    &ctx.home_dir,
                    p.settings_override.as_ref(),
                    in_progress,
                    last_error,
                );
                // Omit `"revisions"` from lock-free semantic replies so they never advance
                // `wb.lastSyncedRevisions` ahead of the webview's hydrated snapshot (Round-3 P1-3).
                Ok(json!({
                    "snapshot_omitted": true,
                    "result": serde_json::to_value(status)?,
                }))
            })();
            return Some(res);
        }
        if command == "semantic_recall_set_api_key" {
            let res = (|| -> Result<Value> {
                let p: ipc_payloads::SemanticRecallSetApiKeyPayload =
                    ipc_payloads::parse_payload(command, payload.clone())?;
                if keystave_core::is_untrusted_project_ks_home(
                    &ctx.home_dir,
                    ctx.active_project_root.as_deref(),
                ) {
                    bail!("Refusing to store embedding API key inside a project directory");
                }
                let raw_key = p.api_key.as_str();
                let origin = if raw_key.trim().is_empty() {
                    None
                } else {
                    let explicit_base_url = p
                        .base_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let resolved = if let Some(raw_url) = explicit_base_url {
                        let norm = keystave_core::normalize_base_url(
                            keystave_core::SemanticProviderKind::OpenaiCompat,
                            raw_url,
                        )?;
                        canonical_http_origin(&norm)
                    } else {
                        let saved =
                            load_semantic_config(&ctx.home_dir, ctx.active_project_root.as_deref());
                        if saved.provider == keystave_core::SemanticProviderKind::OpenaiCompat {
                            saved
                                .normalized_base_url()
                                .ok()
                                .and_then(|u| canonical_http_origin(&u))
                        } else {
                            None
                        }
                    };
                    if resolved.is_none() {
                        bail!(
                            "Cannot save embedding API key without a valid http(s):// OpenAI-compatible base URL"
                        );
                    }
                    resolved
                };
                Vault::write_embedding_api_key_with_origin_to_ks_dir(
                    &ctx.home_dir,
                    raw_key,
                    origin.as_deref(),
                )?;
                self.semantic_indexer
                    .clear_error_for(ctx.active_project_root.as_deref());
                if !raw_key.trim().is_empty() {
                    self.maybe_schedule_auto_semantic_sync();
                }
                Ok(json!({
                    "snapshot_omitted": true,
                    "result": {
                        "saved": true,
                        "has_embedding_api_key": !raw_key.trim().is_empty(),
                    },
                }))
            })();
            return Some(res);
        }
        if command == "semantic_recall_test" {
            let res = (|| -> Result<Value> {
                let p: ipc_payloads::SemanticRecallTestPayload =
                    ipc_payloads::parse_payload(command, payload.clone())?;
                let out = test_semantic_connection(
                    &ctx.home_dir,
                    ctx.active_project_root.as_deref(),
                    p.settings_override.as_ref(),
                    p.draft_api_key.as_deref(),
                );
                Ok(json!({
                    "snapshot_omitted": true,
                    "result": serde_json::to_value(out)?,
                }))
            })();
            return Some(res);
        }
        if command == "semantic_recall_sync" {
            let res = (|| -> Result<Value> {
                if ctx.read_only_newer_format {
                    bail!("Active project is read-only (newer format)");
                }
                let root = ctx
                    .active_project_root
                    .as_deref()
                    .context("No active project open")?;
                let p: ipc_payloads::SemanticRecallSyncPayload =
                    ipc_payloads::parse_payload(command, payload.clone())?;
                let force_rebuild = p.force_rebuild.unwrap_or(false);
                if p.wait.unwrap_or(false) {
                    let stats = self.semantic_indexer.run_sync_blocking(
                        root,
                        &ctx.home_dir,
                        p.settings_override.as_ref(),
                        force_rebuild,
                    )?;
                    return Ok(json!({
                        "snapshot_omitted": true,
                        "result": serde_json::to_value(stats)?,
                    }));
                }
                if !load_semantic_config(&ctx.home_dir, Some(root)).enabled {
                    bail!("Semantic recall plugin (ext.semantic-recall) is disabled");
                }
                self.semantic_indexer.schedule(
                    root.to_path_buf(),
                    ctx.home_dir.clone(),
                    p.settings_override.clone(),
                    force_rebuild,
                    true,
                );
                let (in_progress, last_error) = self.semantic_indexer.status_for(Some(root));
                let status = inspect_semantic_status(
                    Some(root),
                    &ctx.home_dir,
                    p.settings_override.as_ref(),
                    in_progress,
                    last_error,
                );
                Ok(json!({
                    "snapshot_omitted": true,
                    "result": serde_json::to_value(status)?,
                }))
            })();
            return Some(res);
        }
        if command == "semantic_recall_seeds" {
            let res = (|| -> Result<Value> {
                if ctx.read_only_newer_format {
                    return Ok(json!({
                        "snapshot_omitted": true,
                        "result": { "seeds": [] },
                    }));
                }
                let Some(root) = ctx.active_project_root.as_deref() else {
                    return Ok(json!({
                        "snapshot_omitted": true,
                        "result": { "seeds": [] },
                    }));
                };
                let p: ipc_payloads::SemanticRecallSeedsPayload =
                    ipc_payloads::parse_payload(command, payload.clone())?;
                let branch_id = p
                    .branch_id
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(keystave_core::MAIN_BRANCH);
                let parsed_classes: Vec<NodeClass> = p
                    .classes
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|s| {
                        if s.trim().eq_ignore_ascii_case("unclassified") {
                            Some(NodeClass::Unclassified)
                        } else {
                            NodeClass::parse_authored(s)
                        }
                    })
                    .collect();
                let parsed_maturity: Vec<NodeMaturity> = p
                    .maturity
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|s| NodeMaturity::parse_opt(s))
                    .collect();
                let req = RecallRequest {
                    query: p.query,
                    queries: p.queries.unwrap_or_default(),
                    case_ids: p.case_ids.unwrap_or_default(),
                    tags: p.tags.unwrap_or_default(),
                    classes: parsed_classes,
                    maturity: parsed_maturity,
                    as_of_time: p.as_of_time,
                    hop_depth: p.hop_depth.unwrap_or(2),
                    include_principles: p.include_principles.unwrap_or(true),
                    include_folded: p.include_folded.unwrap_or(false),
                    branch_id: branch_id.to_string(),
                    ..Default::default()
                };
                let (seeds, needs_bg, needs_force) = search_semantic_seeds_detailed(
                    root,
                    &ctx.home_dir,
                    &req,
                    branch_id,
                    p.limit,
                    p.settings_override.as_ref(),
                    None,
                )?;
                if needs_bg {
                    // Pass `override_cfg = None` so routine assistant recalls NEVER cancel or
                    // downgrade an in-progress sync/rebuild for the active project (P1-5).
                    self.semantic_indexer.schedule(
                        root.to_path_buf(),
                        ctx.home_dir.clone(),
                        None,
                        needs_force,
                        true,
                    );
                }
                Ok(json!({
                    "snapshot_omitted": true,
                    "result": { "seeds": seeds },
                }))
            })();
            return Some(res);
        }
        if command == "validate_mode_draft" {
            let parsed = (|| -> Result<Value> {
                let p: ipc_payloads::ValidateModeDraftPayload =
                    ipc_payloads::parse_payload(command, payload.clone())?;
                let yaml = p.yaml.as_str();
                let res = ModeSchema::validate_draft_in_home(
                    yaml,
                    ctx.active_project_root.as_deref(),
                    Some(&ctx.home_dir),
                );
                Ok(json!({
                    "snapshot_omitted": true,
                    "revisions": ctx.revisions,
                    "result": res,
                }))
            })();
            return Some(parsed);
        }
        if command == "list_mode_library" {
            let modes = ModeSchema::list_library_in_home(
                Some(&ctx.home_dir),
                ctx.active_project_root.as_deref(),
            );
            return Some(Ok(json!({
                "snapshot_omitted": true,
                "revisions": ctx.revisions,
                "result": {
                    "modes": modes,
                    "active_mode_id": ctx.active_mode_id,
                },
            })));
        }
        if command == "agent_tool_call" {
            if known_revisions != Some(ctx.revisions) || ctx.read_only_newer_format {
                return None;
            }
            let root = ctx.active_project_root.as_deref()?;
            let parsed: ipc_payloads::AgentToolCallPayload =
                match ipc_payloads::parse_payload(command, payload.clone()) {
                    Ok(p) => p,
                    Err(err) => return Some(Err(err)),
                };
            // Check against the same immutable context whose database and documents we read.
            if parsed.project_id != ctx.active_project_id
                || !root
                    .canonicalize()
                    .is_ok_and(|path| path.to_string_lossy() == parsed.project_root)
            {
                return Some(Err(anyhow::anyhow!("The active assistant project changed")));
            }
            let tool = parsed.tool.as_str();
            let arguments = parsed.arguments.unwrap_or_else(|| json!({}));
            if !matches!(tool, "keystave_read_document" | "keystave_recall") {
                return None;
            }
            let db = Vault::open_compatible_graph_read_only(root).ok()?;
            if db.project_revision().ok()? != ctx.project_revision {
                // Let the normal path refresh the projection and include the missing domains.
                return None;
            }
            if tool == "keystave_read_document" {
                let res = WorkbenchController::read_document_in_root(root, &arguments).map(|doc| {
                    json!({
                        "snapshot_omitted": true,
                        "revisions": ctx.revisions,
                        "result": doc,
                    })
                });
                return Some(res);
            }
            if tool == "keystave_recall" {
                let is_single_project = arguments.get("project_id").is_none()
                    && arguments.get("project_ids").is_none()
                    && arguments.get("cross_project") != Some(&Value::Bool(true));
                if !is_single_project {
                    return None;
                }
                let res = (|| -> Result<Value> {
                    let req: RecallRequest = serde_json::from_value(arguments)?;
                    let mut recall = db.recall(&req)?;
                    let cfg = load_semantic_config(&ctx.home_dir, Some(root));
                    let source_query = std::iter::once(req.query.as_deref().unwrap_or(""))
                        .chain(req.queries.iter().map(String::as_str))
                        .filter(|part| !part.trim().is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                    recall.source_hits = keystave_core::search_source_vectors(
                        root,
                        &ctx.home_dir,
                        cfg.index_sources,
                        &source_query,
                        None,
                        None,
                        None,
                    )
                    .unwrap_or_default()
                    .into_iter()
                    .map(|hit| keystave_core::SourceRecallHit {
                        project_id: Some(ctx.active_project_id.clone()),
                        rel_path: hit.rel_path,
                        line_start: hit.line_start,
                        line_end: hit.line_end,
                        score: hit.score,
                    })
                    .collect();
                    Ok(json!({
                        "snapshot_omitted": true,
                        "revisions": ctx.revisions,
                        "result": serde_json::to_value(recall)?,
                    }))
                })();
                return Some(res);
            }
        }
        None
    }

    pub fn snapshot_revisions(&self) -> Result<Value> {
        self.dispatch_ipc_command("snapshot_revisions", json!({}))
    }

    pub fn with_controller<F, R>(&self, f: F) -> Result<R>
    where
        F: FnOnce(&mut WorkbenchController) -> Result<R>,
    {
        let mut wb = self
            .controller
            .lock()
            .map_err(|_| anyhow::anyhow!("WorkbenchController mutex poisoned"))?;
        let out = f(&mut wb);
        let project_changed = self.sync_read_context_from(&wb);
        drop(wb);
        if project_changed {
            self.maybe_schedule_auto_semantic_sync();
        }
        out
    }

    /// Whether closing the window should release it to the tray (cheap: no snapshot).
    pub fn close_to_tray_enabled(&self) -> bool {
        self.with_controller(|wb| Ok(wb.close_to_tray_enabled))
            .unwrap_or(true)
    }

    pub fn set_http_port(&self, port: u16) -> Result<()> {
        self.with_controller(|wb| {
            wb.set_http_port(port);
            Ok(())
        })
    }

    pub fn status_summary(&self) -> Result<Value> {
        self.with_controller(|wb| {
            let snap = wb.snapshot_state()?;
            Ok(json!({
                "has_active_project": snap.has_active_project,
                "active_project_id": snap.active_project_id,
                "active_dimension": snap.active_dimension,
                "active_theme_id": snap.active_theme_id,
                "node_count": snap.latest_frame.node_count,
                "edge_count": snap.latest_frame.edge_count,
                "runtime_mode": snap.system_tray.runtime_mode,
                "gpu_rendering_suspended": snap.system_tray.gpu_rendering_suspended,
                "builtin_mcp_active": snap.system_tray.builtin_mcp_active,
            }))
        })
    }
}

// Legacy native callers omit both fields. Desktop writes pin the exact project
// and branch observed when the user or assistant initiated the operation.
fn check_write_context(
    wb: &WorkbenchController,
    project: Option<String>,
    branch: Option<String>,
) -> Result<()> {
    match (project, branch) {
        (None, None) => Ok(()),
        (Some(project), Some(branch))
            if project == wb.active_project_id && branch == wb.active_branch_id =>
        {
            Ok(())
        }
        _ => bail!("Write cancelled because the active project or branch changed"),
    }
}

fn prefetch_agent_source_hits(
    ctx: &BridgeReadContext,
    payload: &Value,
) -> Option<Vec<keystave_core::SourceRecallHit>> {
    if payload.get("tool").and_then(Value::as_str) != Some("keystave_recall") {
        return None;
    }
    let root = ctx.active_project_root.as_deref()?;
    let project_root_matches = payload
        .get("project_root")
        .and_then(Value::as_str)
        .is_some_and(|raw| {
            root.canonicalize()
                .is_ok_and(|path| path.to_string_lossy() == raw)
        });
    if payload.get("project_id").and_then(Value::as_str) != Some(ctx.active_project_id.as_str())
        || !project_root_matches
    {
        return None;
    }
    let args = payload
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let req: RecallRequest = serde_json::from_value(args).ok()?;
    let cfg = load_semantic_config(&ctx.home_dir, Some(root));
    if !cfg.index_sources {
        return None;
    }
    let query = std::iter::once(req.query.as_deref().unwrap_or(""))
        .chain(req.queries.iter().map(String::as_str))
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Some(
        keystave_core::search_source_vectors(root, &ctx.home_dir, true, &query, None, None, None)
            .unwrap_or_default()
            .into_iter()
            .map(|hit| keystave_core::SourceRecallHit {
                project_id: Some(ctx.active_project_id.clone()),
                rel_path: hit.rel_path,
                line_start: hit.line_start,
                line_end: hit.line_end,
                score: hit.score,
            })
            .collect(),
    )
}

fn attach_agent_source_hits(value: &mut Value, source_hits: Vec<keystave_core::SourceRecallHit>) {
    if let Some(result) = value.get_mut("result").and_then(Value::as_object_mut) {
        result.insert(
            "source_hits".to_string(),
            serde_json::to_value(source_hits).unwrap_or_else(|_| json!([])),
        );
    }
}

fn compact_snapshot_object(
    obj: &mut serde_json::Map<String, Value>,
    known: keystave_renderer::WorkbenchRevisions,
    current: keystave_renderer::WorkbenchRevisions,
) {
    if obj.get("snapshot_omitted") == Some(&Value::Bool(true)) {
        return;
    }
    if obj.get("has_active_project") != Some(&Value::Bool(true)) {
        return;
    }
    if !obj.contains_key("revisions") {
        return;
    }
    if known.scene == current.scene && obj.remove("scene").is_some() {
        obj.insert("scene_omitted".to_string(), Value::Bool(true));
    }
    if known.files == current.files && obj.contains_key("vault_files") {
        obj.remove("vault_files");
        obj.remove("source_dirs");
        obj.remove("active_file_content");
        obj.insert("files_omitted".to_string(), Value::Bool(true));
    }
}

fn compact_snapshot_for_known_revisions(
    val: &mut Value,
    known: keystave_renderer::WorkbenchRevisions,
    current: keystave_renderer::WorkbenchRevisions,
) {
    if let Some(snap_obj) = val.get_mut("snapshot").and_then(Value::as_object_mut) {
        compact_snapshot_object(snap_obj, known, current);
    } else if let Some(top_obj) = val.as_object_mut() {
        compact_snapshot_object(top_obj, known, current);
    }
}

fn resolve_startup_vault_for_home(
    home_dir: &Path,
    explicit_vault: Option<&Path>,
) -> Result<Option<Vault>> {
    use keystave_core::projects::reopen;

    // An existing index may predate a broken Markdown edit. A new selection
    // must be replayable before the controller registers it as the default.
    let replay = |root: &Path| -> Result<Vault> {
        let revision = reopen::inspection_revision(root)?;
        let mut vault = Vault::open(root)?;
        vault.sync_all()?;
        reopen::verify_inspection(root, Some(&revision))?;
        Ok(vault)
    };
    if let Some(v_path) = explicit_vault {
        // Even opening a project may create or migrate its index. Validate the
        // registration before touching a missing or replaced directory.
        let vault = if keystave_core::is_initialized_vault_dir(v_path) {
            reopen::open_registered(home_dir, v_path)?;
            replay(v_path)?
        } else {
            reopen::switchable_id(home_dir, v_path)?;
            Vault::init(v_path)?
        };
        return Ok(Some(vault));
    }

    // Starting the workbench persists its selection. Never silently replace an
    // offline active registration with an unrelated project on the next launch.
    match keystave_core::projects::try_read_mcp_tray_config_in_home(home_dir) {
        Err(_) => return Ok(None),
        Ok((_, Some(id), ..)) => {
            return Ok(
                keystave_core::projects::resolve_registered_project(home_dir, &id)
                    .and_then(|root| Vault::open(root).ok()),
            );
        }
        Ok((_, None, ..)) => {}
    }

    if keystave_core::resolve_keystave_home_dir().as_deref() == Some(home_dir) {
        if let Some(default_path) = keystave_core::resolve_default_workspace_vault_path(None) {
            if keystave_core::is_initialized_vault_dir(&default_path)
                && reopen::check_implicit(home_dir, &default_path).is_ok()
            {
                if let Ok(vault) = replay(&default_path) {
                    return Ok(Some(vault));
                }
            }
        }
    }

    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::ipc_contract_tests::scoped;
    use super::*;
    use tempfile::TempDir;

    /// A bridge over a vault as `Vault::init` used to leave it: the W partnership sample, no tutorial.
    fn sample_bridge(root: &std::path::Path) -> TauriHostBridge {
        drop(keystave_core::fixtures::init_with_w_partnership_sample(root).expect("sample vault"));
        TauriHostBridge::open_or_init(root, 1280, 720).expect("init bridge")
    }

    #[test]
    fn a_case_saved_in_another_editor_reaches_the_snapshot() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = Arc::new(TauriHostBridge::open_or_init(tmp.path(), 640, 360).expect("bridge"));
        bridge.watch_vault().expect("watch");
        std::thread::sleep(std::time::Duration::from_millis(300));

        let root = bridge
            .with_controller(|wb| Ok(wb.active_project_root().expect("active root").to_path_buf()))
            .expect("root");
        std::fs::write(
            root.join(".keystave/cases/from-editor.md"),
            "---\ncase_id: \"from-editor\"\ntitle: \"From editor\"\nmode: \"decision_os\"\n---\n\n- [fact] #ed-01 @2026-01-05 Saved in another editor\n",
        )
        .expect("write");

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut seen = false;
        let mut last_snap = Value::Null;
        while !seen && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(100));
            let snap = bridge
                .dispatch_ipc_command("snapshot_state", json!({}))
                .expect("snapshot");
            seen = snap["scene"]["nodes"].as_array().is_some_and(|nodes| {
                nodes
                    .iter()
                    .any(|n| n["node_id"] == "ed-01" || n["node_id"] == "#ed-01")
            });
            last_snap = snap;
        }
        assert!(
            seen,
            "the watcher should sync the external edit into the scene (root={}, revisions={}, vault_files={}, nodes={})",
            root.display(),
            last_snap["revisions"],
            last_snap["vault_files"],
            last_snap["scene"]["nodes"]
        );
    }

    #[test]
    fn empty_workspace_starts_without_creating_default_vault_and_rearms_watcher_on_open() {
        let ws = TempDir::new().expect("tempdir");
        let ks_home = ws.path().join("ks-home");
        let bridge =
            Arc::new(TauriHostBridge::open_workspace(ks_home.clone(), None, 1280, 720).unwrap());
        bridge.watch_vault().expect("watch empty workspace");

        let snap = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot");
        assert_eq!(snap["has_active_project"], false);
        assert_eq!(snap["active_project_id"], "");
        assert!(!ks_home.join("vault").exists());

        let proj_dir = ws.path().join("my-notes");
        std::fs::create_dir_all(proj_dir.join("docs")).unwrap();
        std::fs::write(proj_dir.join("docs/idea.md"), "# Idea\nZero copy note\n").unwrap();

        let inspected = bridge
            .dispatch_ipc_command(
                "inspect_project_directory",
                json!({ "path": proj_dir.to_string_lossy() }),
            )
            .expect("inspect");
        assert_eq!(inspected["result"]["has_keystave_dir"], false);
        assert_eq!(inspected["result"]["existing_source_count"], 1);

        let opened = bridge
            .dispatch_ipc_command(
                "open_or_init_project_directory",
                json!({
                    "path": proj_dir.to_string_lossy(),
                    "name": "My Notes",
                    "mode": "research_inquiry"
                }),
            )
            .expect("open_or_init_project_directory");
        assert_eq!(opened["has_active_project"], true);
        let my_notes_pid = opened["active_project_id"]
            .as_str()
            .expect("active_project_id");
        assert!(
            my_notes_pid.starts_with("my-notes-") && my_notes_pid.len() == "my-notes-".len() + 6,
            "expected my-notes-<6hex>, got {my_notes_pid}"
        );
        assert!(
            !proj_dir.join(".keystave/cases/01-kickoff.md").exists(),
            "existing notes folder must not receive starter kickoff case"
        );
        assert!(opened["vault_files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["rel_path"] == "sources/docs/idea.md"));
    }

    /// Per-request `_meta` of an MCP 2026-07-28 client.
    fn mcp_meta() -> Value {
        json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
        })
    }

    fn agent_tool(bridge: &TauriHostBridge, tool: &str, arguments: Value) -> Result<Value> {
        bridge.dispatch_current(
            "agent_tool_call",
            scoped(
                &bridge.dispatch_ipc_command("snapshot_state", json!({}))?,
                json!({ "tool": tool, "arguments": arguments }),
            ),
        )
    }

    #[test]
    fn agent_tool_call_refuses_a_stale_project_on_both_read_paths_and_writes() {
        let tmp = TempDir::new().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        for root in [&a, &b] {
            std::fs::create_dir_all(root).unwrap();
            std::fs::write(root.join("note.md"), "private").unwrap();
        }
        let bridge =
            TauriHostBridge::open_workspace(tmp.path().join("home"), Some(&a), 320, 240).unwrap();
        let before = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .unwrap();
        let after = bridge
            .dispatch_ipc_command(
                "open_or_init_project_directory",
                json!({ "path": b, "name": "project B" }),
            )
            .unwrap();
        let rev = serde_json::from_value(after["revisions"].clone()).unwrap();
        for known in [None, Some(rev)] {
            for (tool, arguments) in [
                ("keystave_read_document", json!({"path":"sources/note.md"})),
                ("keystave_recall", json!({"query":"private"})),
                (
                    "keystave_edit_document",
                    json!({"path":"sources/note.md", "old_text":"private", "new_text":"changed"}),
                ),
            ] {
                let args = json!({"tool":tool, "arguments": arguments});
                assert!(bridge
                    .dispatch_current_with_revisions("agent_tool_call", args.clone(), known)
                    .is_err());
                for key in ["project_id", "project_root"] {
                    let mut stale = scoped(&after, args.clone());
                    stale[key] = before[format!("active_{key}")].clone();
                    let error = bridge
                        .dispatch_current_with_revisions("agent_tool_call", stale, known)
                        .unwrap_err();
                    assert!(error.to_string().contains("project"), "{error}");
                }
            }
        }
        assert_eq!(
            std::fs::read_to_string(b.join("note.md")).unwrap(),
            "private"
        );
    }

    #[test]
    fn agent_tools_recall_read_and_edit_the_active_project() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());
        let path = "cases/2025-w-partnership.md";

        let recall =
            agent_tool(&bridge, "keystave_recall", json!({ "query": "失约" })).expect("recall");
        let recalled = recall["result"]["nodes"].as_array().expect("nodes");
        assert!(
            recalled.iter().any(|n| n.to_string().contains("f-102")),
            "{recall}"
        );
        assert!(
            recall["snapshot"]["active_project_id"].is_string(),
            "a snapshot rides along"
        );

        let read =
            agent_tool(&bridge, "keystave_read_document", json!({ "path": path })).expect("read");
        assert!(read["result"]["content"]
            .as_str()
            .unwrap()
            .contains("#d-401"));

        // Write a fresh unextracted source note and verify both `keystave_overview` (`source_inventory`)
        // and `keystave_list_sources` report it.
        std::fs::write(
            tmp.path().join("imported-notes.md"),
            "# Imported Notes\nRaw project context\n",
        )
        .expect("write source");
        let list_res = agent_tool(
            &bridge,
            "keystave_list_sources",
            json!({ "unextracted_only": true }),
        )
        .expect("list_sources");
        assert!(
            list_res["result"]["sources"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["rel_path"] == "sources/imported-notes.md" && s["extracted"] == false),
            "{list_res}"
        );
        let ov_res = agent_tool(&bridge, "keystave_overview", json!({})).expect("overview");
        assert!(
            ov_res["result"]["source_inventory"]["unextracted_sources"]
                .as_u64()
                .unwrap_or(0)
                >= 1,
            "{ov_res}"
        );

        // `keystave_edit_document` is restricted to `sources/*`; structured `cases/*` and
        // `principles/*` documents must fail safely in favor of `keystave_upsert` / `keystave_invalidate`.
        let err_case = agent_tool(
            &bridge,
            "keystave_edit_document",
            json!({ "path": path, "old_text": "立即终止合作谈判止损", "new_text": "x" }),
        )
        .expect_err("structured case file must be read-only for keystave_edit_document");
        assert!(err_case.to_string().contains("sources/*"), "{err_case}");
        let err_prin = agent_tool(
            &bridge,
            "keystave_edit_document",
            json!({ "path": "principles/core-principles.md", "old_text": "principles", "new_text": "x" }),
        )
        .expect_err("structured principles file must be read-only for keystave_edit_document");
        assert!(err_prin.to_string().contains("sources/*"), "{err_prin}");

        // `keystave_edit_document` succeeds on free-form `sources/*` notes and supports atomic undo
        std::fs::write(
            tmp.path().join("imported-notes.md"),
            "# Imported Notes\nRaw project context\nRepeated marker · Repeated marker\n",
        )
        .expect("rewrite source");
        let source_path = "sources/imported-notes.md";
        let edit = agent_tool(
            &bridge,
            "keystave_edit_document",
            json!({ "path": source_path, "old_text": "Raw project context", "new_text": "Reviewed project context (annotated)" }),
        )
        .expect("edit source note");
        let mutation_id = edit["result"]["mutation_id"]
            .as_str()
            .expect("mutation id")
            .to_string();
        let disk_source = tmp.path().join("imported-notes.md");
        let on_disk = std::fs::read_to_string(&disk_source).unwrap();
        assert!(on_disk.contains("Reviewed project context (annotated)"));
        assert!(edit["snapshot"]["overview"]["recent_mutations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["mutation_id"] == mutation_id.as_str() && m["source_channel"] == "agent"));

        bridge
            .dispatch_current("undo_last_mutation", json!({ "mutation_id": mutation_id }))
            .expect("undo source edit");
        let restored = std::fs::read_to_string(&disk_source).unwrap();
        assert!(
            restored.contains("Raw project context"),
            "the source edit is undoable"
        );

        for (args, expected) in [
            (
                json!({ "path": source_path, "old_text": "不存在的文字", "new_text": "x" }),
                "not found",
            ),
            (
                json!({ "path": source_path, "old_text": "Repeated marker", "new_text": "x" }),
                "matches",
            ),
            (
                json!({ "path": "sources/../secret.md", "old_text": "a", "new_text": "b" }),
                "invalid source path segment",
            ),
        ] {
            let err = agent_tool(&bridge, "keystave_edit_document", args).expect_err("refused");
            assert!(err.to_string().contains(expected), "{err}");
        }

        let upsert = agent_tool(
            &bridge,
            "keystave_upsert",
            json!({
                "case_id": "2025-w-partnership",
                "nodes": [{ "id": "n-950", "node_type": "note", "content": "助理补充的复盘要点", "supports": ["d-401"] }]
            }),
        )
        .expect("upsert");
        let disk_case = tmp.path().join(".keystave").join(path);
        assert_eq!(upsert["result"]["case_id"], "2025-w-partnership");
        assert!(std::fs::read_to_string(&disk_case)
            .unwrap()
            .contains("#n-950"));
    }

    #[test]
    fn agent_permission_is_a_snapshot_field_saved_in_the_primary_config() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());
        let snap = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot");
        assert_eq!(snap["agent_permission"], "confirm_risky");
        let snap = bridge
            .dispatch_ipc_command("set_agent_permission", json!({ "level": "read_only" }))
            .expect("set");
        assert_eq!(snap["agent_permission"], "read_only");
        let config = std::fs::read_to_string(tmp.path().join(".keystave/config.toml")).unwrap();
        assert!(
            config.contains("[agent]") && config.contains("read_only"),
            "{config}"
        );
        assert!(bridge
            .dispatch_ipc_command("set_agent_permission", json!({ "level": "sudo" }))
            .is_err());
    }

    #[test]
    fn mcp_permission_gates_external_agents_on_the_builtin_endpoint() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());
        let snap = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot");
        assert_eq!(snap["mcp_permission"], "confirm_writes");
        bridge
            .dispatch_ipc_command("set_mcp_permission", json!({ "level": "read_only" }))
            .expect("set");
        let before =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md"))
                .unwrap();
        let res = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:cursor",
                    "rpc": {
                        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                        "params": { "_meta": mcp_meta(), "name": "keystave_upsert", "arguments": {
                            "case_id": "2025-w-partnership",
                            "nodes": [{ "id": "n-960", "node_type": "note", "content": "x" }]
                        } }
                    }
                }),
            )
            .expect("rpc");
        assert_eq!(res["rpc_response"]["result"]["isError"], true, "{res}");
        let after =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md"))
                .unwrap();
        assert_eq!(before, after);
        assert!(bridge
            .dispatch_ipc_command("set_mcp_permission", json!({ "level": "root" }))
            .is_err());
    }

    #[test]
    fn agent_tools_keep_mainline_documents_read_only_on_a_what_if_branch() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());
        bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "keep-talking",
                    "pivot_node_id": "d-401",
                    "title": "继续谈",
                    "hypothesis": "对方补偿",
                    "decision_content": "接受 10% 占股"
                }),
            )
            .expect("branch");
        bridge
            .dispatch_ipc_command(
                "set_active_branch",
                json!({ "branch_id": "what-if/keep-talking" }),
            )
            .expect("switch");
        let before =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md"))
                .unwrap();

        let err = agent_tool(
            &bridge,
            "keystave_edit_document",
            json!({ "path": "cases/2025-w-partnership.md", "old_text": "立即终止合作谈判止损", "new_text": "x" }),
        )
        .expect_err("read-only");
        assert!(
            err.to_string().contains("read-only on what-if branch"),
            "{err}"
        );
        let err = agent_tool(
            &bridge,
            "keystave_upsert",
            json!({ "case_id": "2025-w-partnership", "nodes": [{ "id": "n-951", "node_type": "note", "content": "x" }] }),
        )
        .expect_err("refused");
        assert!(err.to_string().contains("upsert_what_if_node"), "{err}");

        agent_tool(
            &bridge,
            "keystave_read_document",
            json!({ "path": "cases/2025-w-partnership.md" }),
        )
        .expect("reading is fine anywhere");
        let after =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md"))
                .unwrap();
        assert_eq!(before, after, "mainline Markdown is untouched");
    }

    #[test]
    fn what_if_commands_that_name_no_branch_are_refused() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());
        // A branch with the id the host used to fall back to (PIT-37).
        bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "accept-offer",
                    "pivot_node_id": "d-401",
                    "title": "接受报价",
                    "hypothesis": "对方补偿",
                    "decision_content": "接受 10% 占股"
                }),
            )
            .expect("branch");
        let steps_of = |snap: &Value| {
            snap["scene"]["nodes"]
                .as_array()
                .map(|nodes| nodes.len())
                .unwrap_or(0)
        };
        bridge
            .dispatch_ipc_command(
                "set_active_branch",
                json!({ "branch_id": "what-if/accept-offer" }),
            )
            .expect("switch");
        let before = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot");
        assert!(steps_of(&before) > 0, "the branch scene has nodes");
        let case_before =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md"))
                .unwrap();

        for (command, payload) in [
            ("upsert_what_if_node", json!({ "content": "补充推演步骤" })),
            ("delete_what_if_node", json!({ "node_id": "d-401" })),
            (
                "promote_what_if_branch",
                json!({ "case_id": "2025-w-partnership" }),
            ),
            ("discard_what_if_branch", json!({ "branch_id": "  " })),
        ] {
            let err = bridge
                .dispatch_current(command, payload)
                .expect_err(command);
            assert!(err.to_string().contains("branch_id"), "{command}: {err}");
        }

        let after = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot");
        assert!(
            after["overview"]["branches"]
                .as_array()
                .unwrap()
                .iter()
                .any(|b| b.as_str() == Some("what-if/accept-offer")),
            "the branch is neither promoted nor discarded"
        );
        assert_eq!(
            steps_of(&before),
            steps_of(&after),
            "no step added or removed"
        );
        let case_after =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/2025-w-partnership.md"))
                .unwrap();
        assert_eq!(case_before, case_after, "mainline Markdown is untouched");
    }

    #[test]
    fn test_tauri_host_bridge_all_7_ipc_commands() {
        let ws = TempDir::new().expect("tempdir");
        let ks_home = ws.path().join("ks-home");
        let proj_venture = ws.path().join("proj-2025-venture");
        drop(
            keystave_core::fixtures::init_with_w_partnership_sample(&proj_venture)
                .expect("sample vault"),
        );
        let bridge = TauriHostBridge::open_workspace(ks_home, Some(&proj_venture), 1280, 720)
            .expect("init bridge");

        let r1 = bridge
            .dispatch_ipc_command("set_viewport_dimension", json!({ "dimension": "3d" }))
            .expect("ipc 1");
        assert_eq!(r1["active_dimension"], "3d");
        let venture_pid = keystave_core::resolve_vault_project_id_from_root(&proj_venture);

        let r2 = bridge
            .dispatch_ipc_command(
                "set_scrubber_timestamp",
                json!({ "timestamp": "2026-06-20" }),
            )
            .expect("ipc 2");
        assert!(r2["frame_time_micros"].as_u64().unwrap() < 16_000);

        let r3 = bridge
            .dispatch_ipc_command("highlight_entity_thread", json!({ "entity_name": "老张" }))
            .expect("ipc 3");
        assert!(r3["node_count"].as_u64().unwrap() >= 1);

        for theme_id in ["sky", "metropolis", "oasis", "studio", "cosmos"] {
            let r4 = bridge
                .dispatch_ipc_command("set_visual_theme", json!({ "theme_id": theme_id }))
                .expect("ipc 4");
            assert_eq!(r4["theme_id"], theme_id);
        }

        let saved = bridge
            .dispatch_ipc_command(
                "save_canvas_theme",
                json!({ "theme": {
                    "id": "qa-night",
                    "name": { "zh": "夜色", "en": "Night" },
                    "extends": "cosmos",
                    "tokens": { "accent.primary": "#7AA2F7" },
                    "modules": { "edge": "packet" },
                } }),
            )
            .expect("save a canvas theme");
        assert_eq!(
            saved["theme_id"], "qa-night",
            "the saved theme becomes active"
        );
        let refused = bridge.dispatch_ipc_command(
            "save_canvas_theme",
            json!({ "theme": { "id": "cosmos", "name": { "zh": "x", "en": "x" }, "extends": "sky" } }),
        );
        assert!(
            refused.is_err(),
            "a built-in id cannot be overwritten with a different base"
        );
        let renamed = bridge
            .dispatch_current(
                "rename_canvas_theme",
                json!({ "theme_id": "qa-night", "new_id": "qa-dusk", "name": { "zh": "暮色", "en": "Dusk" } }),
            )
            .expect("rename a canvas theme");
        assert_eq!(
            renamed["theme_id"], "qa-dusk",
            "the renamed theme stays active"
        );
        let deleted = bridge
            .dispatch_current("delete_canvas_theme", json!({ "theme_id": "qa-dusk" }))
            .expect("delete a canvas theme");
        assert_eq!(
            deleted["theme_id"], "studio",
            "deleting the active theme falls back to the default"
        );
        let customized_builtin = bridge
            .dispatch_ipc_command(
                "save_canvas_theme",
                json!({ "theme": {
                    "id": "cosmos",
                    "name": { "zh": "寰宇", "en": "Cosmos" },
                    "extends": "cosmos",
                    "tokens": { "accent.primary": "#7AA2F7" },
                } }),
            )
            .expect("customize a built-in theme in place");
        assert_eq!(customized_builtin["theme_id"], "cosmos");
        let restored_builtin = bridge
            .dispatch_current("delete_canvas_theme", json!({ "theme_id": "cosmos" }))
            .expect("delete built-in override to restore default");
        assert_eq!(restored_builtin["theme_id"], "cosmos");
        assert!(
            bridge
                .dispatch_current("delete_canvas_theme", json!({ "theme_id": "cosmos" }))
                .is_err(),
            "an unmodified built-in has no file to delete"
        );

        let r5 = bridge
            .dispatch_ipc_command(
                "set_active_branch",
                json!({ "branch_id": "main", "show_what_if_overlay": true }),
            )
            .expect("ipc 5");
        assert!(r5["node_count"].as_u64().unwrap() >= 1);

        let r6 = bridge
            .dispatch_current(
                "submit_cmd_k_dump",
                json!({ "raw_text": "2026-10-15 和 @老张 确认启动架构升级决策" }),
            )
            .expect("ipc 6");
        assert!(!r6["upsert"]["upserted_node_ids"]
            .as_array()
            .unwrap()
            .is_empty());

        let r7 = bridge
            .dispatch_current("undo_last_mutation", json!({}))
            .expect("ipc 7");
        assert!(r7["undo"]["mutation_id"].is_string());

        let r8 = bridge
            .dispatch_current(
                "create_markdown_file",
                scoped(
                    &bridge
                        .dispatch_ipc_command("snapshot_state", json!({}))
                        .unwrap(),
                    json!({ "case_id": "2026-obsidian-split", "title": "Obsidian Split Case" }),
                ),
            )
            .expect("ipc 8 create_markdown_file");
        assert_eq!(
            r8["snapshot"]["active_file_path"],
            "cases/2026-obsidian-split.md"
        );

        let r9 = bridge
            .dispatch_ipc_command(
                "open_markdown_file",
                json!({ "rel_path": "principles/core-principles.md" }),
            )
            .expect("ipc 9 open_markdown_file");
        assert_eq!(r9["active_file_path"], "principles/core-principles.md");
        assert!(r9["active_file_content"]
            .as_str()
            .unwrap()
            .contains("principles_set"));

        assert!(
            bridge
                .dispatch_current(
                    "save_markdown_file",
                    json!({
                        "project_id": r9["active_project_id"],
                        "project_root": r9["active_project_root"],
                        "branch_id": r9["active_branch_id"],
                        "expected_content": "",
                        "rel_path": "cases/2026-obsidian-split.md",
                        "content": "---\ncase_id: 2026-obsidian-split\ntitle: \"Obsidian Split Case\"\n---\n"
                    }),
                )
                .is_err(),
            "structured cases/*.md must reject raw save_markdown_file in favor of upsert_structured_node"
        );

        let r10 = bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "2026-obsidian-split",
                    "branch_id": "main",
                    "node": {
                        "id": "f-777",
                        "kind": "fact",
                        "event_time": "2026-10-15",
                        "entities": ["老张"],
                        "content": "通过结构化节点检查器直接写入的新事实节点"
                    }
                }),
            )
            .expect("ipc 10 upsert_structured_node");
        assert_eq!(r10["result"]["node_id"], "f-777");
        assert!(r10["snapshot"]["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(
                |n| n["node_id"].as_str().unwrap_or("").trim_start_matches('#') == "f-777"
                    && n["line_number"].as_u64().unwrap() >= 1
            ));

        let _ = bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "2026-obsidian-split",
                    "branch_id": "main",
                    "node": {
                        "id": "p-cand-01",
                        "kind": "principle",
                        "content": "高风险付款先经过第三方共管确认",
                        "causes": ["#f-777"]
                    }
                }),
            )
            .expect("upsert candidate principle");
        let after_promote = bridge
            .dispatch_current(
                "promote_node_to_principle",
                json!({ "case_id": "2026-obsidian-split", "node_id": "#p-cand-01" }),
            )
            .expect("promote_node_to_principle");
        assert!(after_promote["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(
                |n| n["node_id"].as_str().unwrap_or("").trim_start_matches('#') == "prin-p-cand-01"
                    && n["tier"] == "principle"
            ));

        let after_del_struct = bridge
            .dispatch_current(
                "delete_structured_node",
                json!({ "case_id": "2026-obsidian-split", "node_id": "#f-777", "branch_id": "main" }),
            )
            .expect("delete_structured_node");
        assert!(!after_del_struct["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["node_id"].as_str().unwrap_or("").trim_start_matches('#') == "f-777"));

        let proj_sci_fi = ws.path().join("proj-sci-fi");
        let r11 = bridge
            .dispatch_ipc_command(
                "open_or_init_project_directory",
                json!({
                    "path": proj_sci_fi.to_string_lossy(),
                    "name": "Sci-Fi Worldbuilding",
                    "mode": "narrative_engine",
                    "description": "Multi-chapter narrative timeline"
                }),
            )
            .expect("ipc 11 open_or_init_project_directory");
        let sci_fi_pid = r11["active_project_id"]
            .as_str()
            .expect("active_project_id");
        assert!(
            sci_fi_pid.starts_with("proj-sci-fi-") && sci_fi_pid.len() == "proj-sci-fi-".len() + 6,
            "expected proj-sci-fi-<6hex>, got {sci_fi_pid}"
        );
        assert!(r11["projects"].as_array().unwrap().len() >= 2);
        assert!(proj_sci_fi.join(".keystave/cases/01-kickoff.md").is_file());

        let r12 = bridge
            .dispatch_ipc_command("switch_project", json!({ "project_id": venture_pid }))
            .expect("ipc 12 switch_project");
        assert_eq!(r12["active_project_id"], venture_pid);

        let r13 = bridge
            .dispatch_current(
                "distill_principle",
                json!({
                    "title": "资金共管与止损红线",
                    "content": "涉及大额资金合作必须设立第三方共管账户，单节点逾期超过7天自动触发熔断。",
                    "tags": ["escrow", "stop-loss"],
                    "derived_from": ["2025-w-partnership"]
                }),
            )
            .expect("ipc 13 distill_principle");
        assert!(r13["snapshot"]["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["tier"] == "principle"
                && n["content"]
                    .as_str()
                    .unwrap_or("")
                    .contains("第三方共管账户")));

        let r14 = bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "milestone-escrow",
                    "pivot_node_id": "#f-101",
                    "title": "平行推演：里程碑分期共管",
                    "hypothesis": "假设首期仅释放 15% 启动金并绑定交付验收",
                    "decision_content": "风险敞口降低 85%，且可随时无损替换供应商"
                }),
            )
            .expect("ipc 14 create_what_if_branch");
        assert_eq!(
            r14["snapshot"]["active_branch_id"],
            "what-if/milestone-escrow"
        );
        assert!(r14["snapshot"]["overview"]["what_if_details"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["branch_id"] == "what-if/milestone-escrow"));

        // Promote `what-if/milestone-escrow` into real `.md` file
        let r14b = bridge
            .dispatch_current(
                "promote_what_if_branch",
                json!({ "branch_id": "what-if/milestone-escrow" }),
            )
            .expect("ipc 14b promote_what_if_branch");
        assert_eq!(r14b["active_branch_id"], "main");
        assert!(r14b["overview"]["recent_mutations"]
            .as_array()
            .unwrap()
            .first()
            .and_then(|m| m["previous_markdown"].as_str())
            .map(|s| !s.is_empty())
            .unwrap_or(false));

        // Create and discard a temporary what-if branch
        let _ = bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "temp-sandbox",
                    "pivot_node_id": "#f-101",
                    "title": "临时推演",
                    "hypothesis": "测试丢弃分支",
                    "decision_content": "将被丢弃"
                }),
            )
            .expect("create temp what-if");
        let r14c = bridge
            .dispatch_current(
                "discard_what_if_branch",
                json!({ "branch_id": "what-if/temp-sandbox" }),
            )
            .expect("ipc 14c discard_what_if_branch");
        assert_eq!(r14c["active_branch_id"], "main");
        assert!(!r14c["overview"]["branches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b.as_str() == Some("what-if/temp-sandbox")));

        let r16 = bridge
            .dispatch_current(
                "create_source_file",
                scoped(&bridge.dispatch_ipc_command("snapshot_state", json!({})).unwrap(),json!({
                    "source_id": "2026-07-01-board-notes",
                    "title": "7月1日投委会复盘随记",
                    "content": "2026-07-01 @老张 在投委会上确认：所有新合资主体必须先完成穿透尽调与共管开户。",
                    "linked_case_id": "2025-w-partnership"
                })),
            )
            .expect("ipc 16 create_source_file");
        let r16 = &r16["snapshot"];
        assert_eq!(r16["active_file_path"], "sources/2026-07-01-board-notes.md");
        // `content` is the file as written (the create dialog sends its first note here).
        assert_eq!(
            r16["active_file_content"],
            "2026-07-01 @老张 在投委会上确认：所有新合资主体必须先完成穿透尽调与共管开户。"
        );
        assert!(
            r16["vault_files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f["rel_path"] == "sources/2026-07-01-board-notes.md"
                    && f["kind"] == "source")
        );

        let r17 = bridge
            .dispatch_current(
                "extract_from_source_to_case",
                json!({
                    "project_id": r16["active_project_id"],
                    "branch_id": r16["active_branch_id"],
                    "source_path": "sources/2026-07-01-board-notes.md",
                    "case_id": "2025-w-partnership",
                    "raw_excerpt": "2026-07-01 @老张 在投委会上确认：所有新合资主体必须先完成穿透尽调与共管开户",
                    "line_range": "L1"
                }),
            )
            .expect("ipc 17 extract_from_source_to_case");
        assert_eq!(r17["active_file_path"], "cases/2025-w-partnership.md");
        assert!(r17["active_file_content"]
            .as_str()
            .unwrap()
            .contains("@source: sources/2026-07-01-board-notes.md#L1"));

        // 18. Global App-Level BYOK Configuration (shared across all projects by default)
        let r18 = bridge
            .dispatch_current(
                "configure_byok_provider",
                json!({
                    "scope": "global",
                    "override_global": false,
                    "provider": "openai-compatible",
                    "model": "gpt-4o-mini",
                    "base_url": "https://api.openai.com/v1",
                    "api_key_env": "OPENAI_API_KEY"
                }),
            )
            .expect("ipc 18 configure_byok_provider global");
        assert_eq!(r18["byok"]["project_override_enabled"], false);
        assert_eq!(
            r18["byok"]["effective_config"]["provider"],
            "openai-compatible"
        );
        assert_eq!(r18["byok"]["effective_config"]["model"], "gpt-4o-mini");
        assert_eq!(
            r18["byok"]["effective_config"]["api_key_env"],
            "OPENAI_API_KEY"
        );
        assert!(r18["byok"]["secret_storage"]["store_file"].is_string());

        // Switching to another project inherits the Global BYOK config automatically
        let r19 = bridge
            .dispatch_ipc_command("switch_project", json!({ "project_id": sci_fi_pid }))
            .expect("ipc 19 switch_project inherits global byok");
        assert_eq!(r19["byok"]["project_override_enabled"], false);
        assert_eq!(r19["byok"]["effective_config"]["model"], "gpt-4o-mini");

        // 20. Per-Project Override (`override_global: true`) overrides only `proj-sci-fi`
        let r20 = bridge
            .dispatch_current(
                "configure_byok_provider",
                json!({
                    "scope": "project",
                    "override_global": true,
                    "provider": "openai",
                    "model": "gpt-4o-mini",
                    "base_url": "https://api.openai.com/v1",
                    "api_key_env": "OPENAI_API_KEY"
                }),
            )
            .expect("ipc 20 configure_byok_provider project override");
        assert_eq!(r20["byok"]["project_override_enabled"], true);
        assert_eq!(r20["byok"]["effective_config"]["provider"], "openai");
        assert_eq!(r20["byok"]["effective_config"]["model"], "gpt-4o-mini");
        assert_eq!(
            r20["byok"]["effective_config"]["api_key_env"],
            "OPENAI_API_KEY"
        );
        assert_eq!(r20["byok"]["global_config"]["model"], "gpt-4o-mini");
        assert_eq!(
            r20["byok"]["global_config"]["api_key_env"],
            "OPENAI_API_KEY"
        );

        // Switching back to `proj-2025-venture` still uses the Global BYOK config (`gpt-4o-mini`)
        let r21 = bridge
            .dispatch_ipc_command("switch_project", json!({ "project_id": venture_pid }))
            .expect("ipc 21 switch_project keeps global default");
        assert_eq!(r21["byok"]["project_override_enabled"], false);
        assert_eq!(r21["byok"]["effective_config"]["model"], "gpt-4o-mini");

        // 22. Switch into Lightweight Background Mode (`headless_mcp`) via System Tray IPC
        let r22 = bridge
            .dispatch_ipc_command("enter_lightweight_mcp_mode", json!({}))
            .expect("ipc 22 enter_lightweight_mcp_mode");
        assert_eq!(r22["system_tray"]["runtime_mode"], "headless_mcp");
        assert_eq!(r22["system_tray"]["window_visible"], false);
        assert_eq!(r22["system_tray"]["gpu_rendering_suspended"], true);
        assert_eq!(r22["system_tray"]["builtin_mcp_active"], true);
        assert_eq!(r22["latest_frame"]["frame_time_micros"], 0);

        // 23. Dispatch Built-in Headless MCP JSON-RPC 2.0 while in Lightweight Background Mode
        let r23_tools = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:cursor",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 101,
                        "method": "tools/list",
                        "params": { "_meta": mcp_meta() }
                    }
                }),
            )
            .expect("ipc 23 dispatch_builtin_mcp_rpc tools/list");
        assert_eq!(r23_tools["rpc_response"]["id"], 101);
        let tools = r23_tools["rpc_response"]["result"]["tools"]
            .as_array()
            .unwrap();
        assert_eq!(tools.len(), 8);
        assert!(tools.iter().any(|tool| tool["name"] == "keystave_undo"));
        assert_eq!(r23_tools["snapshot"]["system_tray"]["mcp_call_count"], 1);

        bridge
            .dispatch_ipc_command("set_mcp_permission", json!({ "level": "allow_writes" }))
            .expect("allow the direct MCP write in this scenario");
        let r23_upsert = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:cursor",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 102,
                        "method": "tools/call",
                        "params": {
                            "_meta": mcp_meta(),
                            "name": "keystave_upsert",
                            "arguments": {
                                "case_id": "2025-w-partnership",
                                "section_heading": "Headless Tray MCP Audit",
                                "nodes": [
                                    {
                                        "id": "d-888",
                                        "node_type": "decision",
                                        "event_time": "2026-07-12",
                                        "entities": ["老张"],
                                        "content": "轻量后台 MCP 模式下由外部 Agent 直接写入的风控裁决节点"
                                    }
                                ]
                            }
                        }
                    }
                }),
            )
            .expect("ipc 23b dispatch_builtin_mcp_rpc keystave_upsert");
        assert_eq!(
            r23_upsert["rpc_response"]["result"]["isError"],
            serde_json::Value::Bool(false)
        );
        assert_eq!(r23_upsert["snapshot"]["system_tray"]["mcp_call_count"], 2);
        assert_eq!(
            r23_upsert["snapshot"]["system_tray"]["last_mcp_tool"],
            "keystave_upsert"
        );
        assert_eq!(
            r23_upsert["snapshot"]["system_tray"]["last_mcp_agent"],
            "mcp:cursor"
        );

        // 24. Wake Full Workbench from System Tray and verify GPU rendering resumes + new MCP node is present
        let r24 = bridge
            .dispatch_ipc_command("wake_workbench_from_tray", json!({}))
            .expect("ipc 24 wake_workbench_from_tray");
        assert_eq!(r24["system_tray"]["runtime_mode"], "workbench");
        assert_eq!(r24["system_tray"]["window_visible"], true);
        assert_eq!(r24["system_tray"]["desktop_shell_released"], false);
        assert_eq!(r24["system_tray"]["close_to_tray_enabled"], true);
        assert_eq!(r24["system_tray"]["gpu_rendering_suspended"], false);
        assert_eq!(
            r24["system_tray"]["builtin_mcp_http_endpoint"],
            "http://127.0.0.1:4319/api/mcp"
        );
        assert!(r24["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["node_id"].as_str().unwrap_or("").trim_start_matches('#') == "d-888"));

        bridge.set_http_port(4325).expect("set_http_port");
        let r25 = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot after set_http_port");
        assert_eq!(
            r25["system_tray"]["builtin_mcp_http_endpoint"],
            "http://127.0.0.1:4325/api/mcp"
        );
        assert_eq!(r25["system_tray"]["mcp_project_scope"], "all");
        assert_eq!(r25["system_tray"]["tray_icon_status_mode"], "none");
        assert_eq!(r25["system_tray"]["tray_menu_show_status"], false);

        let r26 = bridge
            .dispatch_ipc_command(
                "configure_system_tray_display",
                json!({
                    "icon_status_mode": "mcp_calls",
                    "menu_show_status": true,
                    "mcp_project_scope": "all"
                }),
            )
            .expect("configure_system_tray_display");
        assert_eq!(r26["system_tray"]["tray_icon_status_mode"], "mcp_calls");
        assert_eq!(r26["system_tray"]["tray_menu_show_status"], true);
        assert_eq!(r26["system_tray"]["mcp_project_scope"], "all");
    }

    #[test]
    fn test_tauri_what_if_multi_step_sandbox_cascade_and_promote_round_trip() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        // Create a dedicated case with a clean 3-node positive causal chain: `#f-501 -> #d-502 -> #o-503`
        let _ = bridge
            .dispatch_current(
                "create_markdown_file",
                scoped(
                    &bridge
                        .dispatch_ipc_command("snapshot_state", json!({}))
                        .unwrap(),
                    json!({ "case_id": "2026-sandbox-deduction", "title": "平行推演沙盒试算验证" }),
                ),
            )
            .expect("create_markdown_file");
        for node in [
            json!({
                "id": "f-501",
                "kind": "fact",
                "event_time": "2026-08-01",
                "entities": ["老张"],
                "content": "供应商提交首版排期承诺"
            }),
            json!({
                "id": "d-502",
                "kind": "decision",
                "event_time": "2026-08-03",
                "content": "批准一次性预付 60% 研发款",
                "causes": ["#f-501"]
            }),
        ] {
            let _ = bridge
                .dispatch_current(
                    "upsert_structured_node",
                    json!({
                        "case_id": "2026-sandbox-deduction",
                        "branch_id": "main",
                        "section_heading": "核心链路",
                        "node": node
                    }),
                )
                .expect("seed node");
        }
        let saved = bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "2026-sandbox-deduction",
                    "branch_id": "main",
                    "section_heading": "核心链路",
                    "node": {
                        "id": "o-503",
                        "kind": "outcome",
                        "event_time": "2026-08-15",
                        "content": "现金流承压且缺乏里程碑约束",
                        "causes": ["#d-502"]
                    }
                }),
            )
            .expect("seed #o-503");
        let md_before = saved["snapshot"]["active_file_content"]
            .as_str()
            .expect("active_file_content")
            .to_string();

        // 1. Fork `what-if/escrow-circuit-breaker` from `#f-501`
        let created = bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "escrow-circuit-breaker",
                    "pivot_node_id": "#f-501",
                    "title": "共管熔断替代推演",
                    "hypothesis": "假设改为第三方共管账户按里程碑释放资金",
                    "decision_content": "首期仅释放 15% 共管启动金"
                }),
            )
            .expect("create_what_if_branch");
        assert_eq!(
            created["snapshot"]["active_branch_id"],
            "what-if/escrow-circuit-breaker"
        );
        let wi_file = tmp
            .path()
            .join(".keystave/what-if/escrow-circuit-breaker.md");
        assert!(wi_file.is_file(), "what-if branch must persist to disk");

        // 2. Append a counterfactual `falsifies` step against `#d-502` + a downstream `outcome` step
        let after_falsify = bridge
            .dispatch_current(
                "upsert_what_if_node",
                json!({
                    "branch_id": "what-if/escrow-circuit-breaker",
                    "case_id": "2026-sandbox-deduction",
                    "node_type": "decision",
                    "content": "否决无担保 60% 一次性预付方案",
                    "target_node_id": "#d-502",
                    "relation": "falsifies"
                }),
            )
            .expect("upsert_what_if_node falsifies");
        let after_falsify = &after_falsify["snapshot"];

        // Mainline `.md` content must remain 100% untouched during sandbox deduction
        assert_eq!(
            after_falsify["active_file_content"].as_str().unwrap(),
            md_before
        );

        // In `what-if/escrow-circuit-breaker`, `#d-502` is `falsified` and downstream `#o-503` cascades to `stale`,
        // while in `main`, both `#d-502` and `#o-503` remain `active`!
        let nodes = after_falsify["scene"]["nodes"].as_array().unwrap();
        let find_status = |id: &str, branch: &str| -> String {
            nodes
                .iter()
                .find(|n| {
                    n["node_id"].as_str().unwrap_or("").trim_start_matches('#') == id
                        && n["branch_id"].as_str() == Some(branch)
                })
                .and_then(|n| n["status"].as_str())
                .unwrap_or("")
                .to_string()
        };
        assert_eq!(find_status("d-502", "main"), "active");
        assert_eq!(find_status("o-503", "main"), "active");
        assert_eq!(
            find_status("d-502", "what-if/escrow-circuit-breaker"),
            "falsified"
        );
        assert_eq!(
            find_status("o-503", "what-if/escrow-circuit-breaker"),
            "stale"
        );

        let falsify_node_id = nodes
            .iter()
            .find(|n| {
                n["branch_id"] == "what-if/escrow-circuit-breaker"
                    && n["content"]
                        .as_str()
                        .unwrap_or("")
                        .contains("否决无担保 60% 一次性预付方案")
            })
            .and_then(|n| n["node_id"].as_str())
            .expect("falsify_node_id")
            .to_string();

        // 3. Append a temporary outcome step, edit it in-place, then delete it (and verify baseline `main` node deletion is blocked)
        let after_temp = bridge
            .dispatch_current(
                "upsert_what_if_node",
                json!({
                    "branch_id": "what-if/escrow-circuit-breaker",
                    "case_id": "2026-sandbox-deduction",
                    "node_type": "outcome",
                    "content": "临时推演步骤初稿",
                    "target_node_id": falsify_node_id,
                    "relation": "causes"
                }),
            )
            .expect("upsert temp step");
        let temp_id = after_temp["snapshot"]["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| {
                n["branch_id"] == "what-if/escrow-circuit-breaker"
                    && n["content"]
                        .as_str()
                        .unwrap_or("")
                        .contains("临时推演步骤初稿")
            })
            .and_then(|n| n["node_id"].as_str())
            .expect("temp_id")
            .to_string();
        assert_eq!(after_temp["result"]["node_id"], temp_id);

        let after_edit = bridge
            .dispatch_current(
                "upsert_what_if_node",
                json!({
                    "branch_id": "what-if/escrow-circuit-breaker",
                    "case_id": "2026-sandbox-deduction",
                    "node_id": temp_id,
                    "node_type": "outcome",
                    "content": "临时推演步骤修订稿",
                    "target_node_id": falsify_node_id,
                    "relation": "supports"
                }),
            )
            .expect("edit temp step");
        assert_eq!(after_edit["result"]["node_id"], temp_id);
        assert!(after_edit["snapshot"]["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["node_id"] == temp_id && n["content"] == "临时推演步骤修订稿"));

        // Deleting a baseline `main` node from a `what-if/*` branch must fail safely
        assert!(bridge
            .dispatch_current(
                "delete_what_if_node",
                json!({
                    "branch_id": "what-if/escrow-circuit-breaker",
                    "node_id": "#f-501"
                }),
            )
            .is_err());

        // Deleting the temporary counterfactual step succeeds cleanly
        let after_del = bridge
            .dispatch_current(
                "delete_what_if_node",
                json!({
                    "branch_id": "what-if/escrow-circuit-breaker",
                    "node_id": temp_id
                }),
            )
            .expect("delete temp step");
        assert!(!after_del["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["node_id"] == temp_id));

        // 4. Promote weaves the remaining counterfactual steps (including `! falsifies: #d-502`) into `.md`, and Undo restores byte-exact `.md`
        let promoted = bridge
            .dispatch_current(
                "promote_what_if_branch",
                json!({ "branch_id": "what-if/escrow-circuit-breaker" }),
            )
            .expect("promote_what_if_branch");
        let promoted_md = promoted["active_file_content"].as_str().unwrap();
        assert!(promoted_md.contains("否决无担保 60% 一次性预付方案"));
        assert!(promoted_md.contains("! falsifies: #d-502"));
        assert!(!wi_file.exists(), "promote removes what-if branch file");

        let undone = bridge
            .dispatch_current("undo_last_mutation", json!({}))
            .expect("undo_last_mutation");
        assert!(undone["undo"]["mutation_id"].is_string());
        assert!(wi_file.is_file(), "undo restores what-if branch file");
        let after_undo_snap = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot_state after undo");
        assert_eq!(
            after_undo_snap["active_file_content"].as_str().unwrap(),
            md_before
        );
        assert!(after_undo_snap["overview"]["branches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b.as_str() == Some("what-if/escrow-circuit-breaker")));

        // 5. Inspect-card stale resolution loop: `invalidate_node` cascades `#d-502` -> `#o-503` (stale),
        // and `revalidate_stale_node` confirms `#o-503` remains active (`revalidated @...`).
        let base_falsified = after_undo_snap["overview"]["falsified_nodes"]
            .as_u64()
            .unwrap();
        let base_stale = after_undo_snap["overview"]["stale_nodes"].as_u64().unwrap();
        let after_inv = bridge
            .dispatch_current(
                "invalidate_node",
                json!({
                    "case_id": "2026-sandbox-deduction",
                    "target_node_id": "#d-502",
                    "invalidated_at": "2026-11-09"
                }),
            )
            .expect("invalidate_node from hud");
        assert_eq!(
            after_inv["overview"]["falsified_nodes"].as_u64().unwrap(),
            base_falsified + 1
        );
        assert_eq!(
            after_inv["overview"]["stale_nodes"].as_u64().unwrap(),
            base_stale + 1
        );

        let after_rev = bridge
            .dispatch_current(
                "revalidate_stale_node",
                json!({
                    "case_id": "2026-sandbox-deduction",
                    "node_id": "#o-503",
                    "revalidated_at": "2026-11-09"
                }),
            )
            .expect("revalidate_stale_node from hud");
        assert_eq!(
            after_rev["overview"]["falsified_nodes"].as_u64().unwrap(),
            base_falsified + 1
        );
        assert_eq!(
            after_rev["overview"]["stale_nodes"].as_u64().unwrap(),
            base_stale
        );
        assert!(after_rev["active_file_content"]
            .as_str()
            .unwrap()
            .contains("revalidated @2026-11-09"));
    }

    #[test]
    fn test_mode_library_and_reclassify_7_ipcs() {
        let ws = tempfile::TempDir::new().unwrap();
        let ks_home = ws.path().join("ks-home");
        let proj = ws.path().join("proj");
        let bridge =
            TauriHostBridge::open_workspace(ks_home, None, 1280, 720).expect("bridge boots");
        bridge
            .dispatch_ipc_command(
                "open_or_init_project_directory",
                json!({
                    "path": proj.to_string_lossy(),
                    "name": "Mode Test",
                    "mode": "decision_os"
                }),
            )
            .expect("init project");

        // 1. list_mode_library returns 7 built-ins initially
        let lib0 = bridge
            .dispatch_ipc_command("list_mode_library", json!({}))
            .expect("list_mode_library");
        assert!(lib0["result"]["modes"].as_array().unwrap().len() >= 7);

        // 2. validate_mode_draft detects valid custom YAML
        let valid_yaml = r#"
schema: 1
id: product_discovery
extends: _core
name: { zh: 产品探索, en: Product Discovery }
description: { zh: 用户洞察与需求实验, en: User discovery and product bets }
kinds:
  用户吐槽: { class: evidence, aliases: [complaint], label: { zh: 用户吐槽, en: Complaint } }
  实验点: { class: option, label: { zh: 实验点, en: Bet } }
"#;
        let val = bridge
            .dispatch_ipc_command("validate_mode_draft", json!({ "yaml": valid_yaml }))
            .expect("validate_mode_draft");
        assert_eq!(val["result"]["valid"], true);
        assert_eq!(val["result"]["id"], "product_discovery");

        // 3. save_mode_to_library persists `<home>/modes/product_discovery.yml`
        let saved = bridge
            .dispatch_ipc_command("save_mode_to_library", json!({ "yaml": valid_yaml }))
            .expect("save_mode_to_library");
        assert_eq!(saved["result"]["entry"]["id"], "product_discovery");
        assert_eq!(saved["result"]["entry"]["source"], "user");

        // 4. Add an unknown [用户吐槽] node (absent from decision_os), then preview + apply
        bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "01-kickoff",
                    "node": {
                        "id": "pain-1",
                        "kind": "用户吐槽",
                        "content": "Customers abandon onboarding on step 2"
                    }
                }),
            )
            .expect("upsert unclassified node");
        let prev = bridge
            .dispatch_ipc_command(
                "preview_mode_change",
                json!({ "mode_id": "product_discovery" }),
            )
            .expect("preview_mode_change");
        assert_eq!(prev["result"]["valid"], true);
        assert_eq!(prev["result"]["newly_classified"], 1);

        let applied = bridge
            .dispatch_current(
                "apply_mode_to_project",
                json!({ "mode_id": "product_discovery" }),
            )
            .expect("apply_mode_to_project");
        assert_eq!(applied["active_mode_schema"]["id"], "product_discovery");
        assert!(!applied["overview"]["unclassified_kinds"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|u| u["kind"] == "用户吐槽"));
        assert!(applied["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["node_id"] == "pain-1" && n["class"] == "evidence"));

        // 5. Undo reverts back to `decision_os`, making `用户吐槽` unclassified again
        bridge
            .dispatch_current("undo_last_mutation", json!({}))
            .expect("undo apply_mode_to_project");
        let after_undo = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot after undo");
        assert_eq!(after_undo["active_mode_schema"]["id"], "decision_os");

        // 6. classify_unclassified_kind classifies `[用户吐槽]` into active `decision_os` mode
        let classified = bridge
            .dispatch_current(
                "classify_unclassified_kind",
                json!({
                    "kind": "用户吐槽",
                    "target_class": "evidence",
                    "label_zh": "用户吐槽",
                    "label_en": "Complaint"
                }),
            )
            .expect("classify_unclassified_kind");
        assert!(classified["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["node_id"] == "pain-1" && n["class"] == "evidence"));

        // 7. delete_mode_from_library removes user mode cleanly
        let deleted = bridge
            .dispatch_ipc_command(
                "delete_mode_from_library",
                json!({ "mode_id": "product_discovery" }),
            )
            .expect("delete_mode_from_library");
        assert_eq!(deleted["result"]["deleted_mode_id"], "product_discovery");
        assert!(!deleted["result"]["modes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == "product_discovery"));
    }

    #[test]
    fn ipc_set_active_branch_accepts_compare_with_main_alias() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "alt-route",
                    "pivot_node_id": "#f-101",
                    "title": "Alt Route"
                }),
            )
            .expect("create_what_if_branch");

        bridge
            .dispatch_ipc_command(
                "set_active_branch",
                json!({
                    "branch_id": "what-if/alt-route",
                    "compare_with_main": false
                }),
            )
            .expect("set_active_branch compare_with_main=false");
        let snap_hidden = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot_state hidden");
        assert_eq!(snap_hidden["active_branch_id"], "what-if/alt-route");
        assert_eq!(snap_hidden["show_what_if_overlay"], false);

        bridge
            .dispatch_ipc_command(
                "set_active_branch",
                json!({
                    "branch_id": "what-if/alt-route",
                    "compare_with_main": true
                }),
            )
            .expect("set_active_branch compare_with_main=true");
        let snap_shown = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot_state shown");
        assert_eq!(snap_shown["show_what_if_overlay"], true);

        let err = bridge
            .dispatch_ipc_command(
                "set_active_branch",
                json!({
                    "branch_id": "main",
                    "compare_with_main": "invalid"
                }),
            )
            .expect_err("mistyped compare_with_main must fail");
        assert!(err.to_string().contains("Invalid IPC payload"));
    }

    #[test]
    fn ipc_distill_principle_accepts_linked_nodes_alias() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        bridge
            .dispatch_current(
                "distill_principle",
                json!({
                    "title": "合同前置审计",
                    "content": "大额放款前必须完成第三方资金共管审计。",
                    "linked_nodes": ["f-101"]
                }),
            )
            .expect("distill_principle with linked_nodes");

        let principles_md =
            std::fs::read_to_string(tmp.path().join(".keystave/principles/core-principles.md"))
                .expect("read core-principles.md");
        assert!(
            principles_md.contains("- derived_from: [\"f-101\"]"),
            "expected derived_from from linked_nodes in:\n{principles_md}"
        );

        let err = bridge
            .dispatch_current(
                "distill_principle",
                json!({
                    "content": "bad types",
                    "linked_nodes": "f-101"
                }),
            )
            .expect_err("mistyped linked_nodes must fail");
        assert!(err.to_string().contains("Invalid IPC payload"));
    }

    #[test]
    fn ipc_move_source_entry_rewrites_citations_and_returns_count_for_both_payload_shapes() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        bridge
            .dispatch_current(
                "create_source_file",
                scoped(
                    &bridge
                        .dispatch_ipc_command("snapshot_state", json!({}))
                        .unwrap(),
                    json!({
                        "source_id": "brief",
                        "title": "Brief",
                        "content": "# Brief\nInitial source note.\n"
                    }),
                ),
            )
            .expect("create_source_file");

        bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "w-partnership",
                    "node": {
                        "id": "cite-brief",
                        "kind": "evidence",
                        "content": "Citation check node",
                        "sources": ["sources/brief.md"]
                    }
                }),
            )
            .expect("upsert_structured_node");

        bridge
            .dispatch_ipc_command(
                "open_markdown_file",
                json!({ "rel_path": "sources/brief.md" }),
            )
            .expect("open_markdown_file");

        let canonical = bridge
            .dispatch_current(
                "move_source_entry",
                json!({
                    "from_rel": "sources/brief.md",
                    "to_rel": "sources/archive/brief.md"
                }),
            )
            .expect("canonical move_source_entry");
        assert_eq!(
            canonical["snapshot"]["active_file_path"],
            "sources/archive/brief.md"
        );
        assert_eq!(canonical["result"]["updated_citations"], 1);
        assert!(tmp.path().join("archive/brief.md").is_file());
        assert!(!tmp.path().join("brief.md").exists());
        let case_after_canonical =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/w-partnership.md"))
                .expect("read case after canonical move");
        assert!(case_after_canonical.contains("sources/archive/brief.md"));

        let legacy = bridge
            .dispatch_current(
                "move_source_entry",
                json!({
                    "from_rel_path": "sources/archive/brief.md",
                    "to_dir": "",
                    "new_name": "final-brief.md"
                }),
            )
            .expect("legacy move_source_entry");
        assert_eq!(
            legacy["snapshot"]["active_file_path"],
            "sources/final-brief.md"
        );
        assert_eq!(legacy["result"]["updated_citations"], 1);
        assert!(tmp.path().join("final-brief.md").is_file());
        assert!(!tmp.path().join("archive/brief.md").exists());
        let case_after_legacy =
            std::fs::read_to_string(tmp.path().join(".keystave/cases/w-partnership.md"))
                .expect("read case after legacy move");
        assert!(case_after_legacy.contains("sources/final-brief.md"));
    }

    #[test]
    fn external_edit_notifies_revisions_listener() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = Arc::new(TauriHostBridge::open_or_init(tmp.path(), 640, 360).expect("bridge"));
        let received = Arc::new(Mutex::new(
            Vec::<keystave_renderer::WorkbenchRevisions>::new(),
        ));
        let sink = Arc::clone(&received);
        bridge.set_revisions_listener(move |rev| {
            sink.lock().unwrap().push(rev);
        });
        bridge.watch_vault().expect("watch");
        std::thread::sleep(std::time::Duration::from_millis(300));

        let before = bridge
            .with_controller(|wb| Ok(wb.revisions()))
            .expect("initial revisions");
        let root = bridge
            .with_controller(|wb| Ok(wb.active_project_root().expect("active root").to_path_buf()))
            .expect("root");
        std::fs::write(
            root.join(".keystave/cases/from-listener-test.md"),
            "---\ncase_id: \"from-listener-test\"\ntitle: \"Listener test\"\nmode: \"decision_os\"\n---\n\n- [fact] #lst-01 @2026-01-05 External save notification\n",
        )
        .expect("write");

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut notified = false;
        while !notified && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(100));
            let events = received.lock().unwrap();
            notified = events
                .iter()
                .any(|rev| rev.scene > before.scene || rev.files > before.files);
        }
        assert!(
            notified,
            "VaultWatcher external edit must invoke revisions_listener with bumped revisions"
        );
    }

    #[test]
    fn a_preindexed_external_edit_invalidates_view_and_assistant_shortcuts() {
        let tmp = TempDir::new().unwrap();
        let bridge = sample_bridge(tmp.path());
        let scope = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .unwrap();
        let old = bridge.with_controller(|wb| Ok(wb.revisions())).unwrap();
        let mut other = Vault::open(tmp.path()).unwrap();
        other.write_case_template("cases/external.md", |id| {
            format!("---\ncase_id: external\ntitle: External\n---\n\n- [fact] #{id} Shared knowledge\n")
        }).unwrap();

        // The shell follows a telemetry response with snapshot_state. A slim
        // response instead would tell the webview to reuse an obsolete graph.
        let view = bridge
            .dispatch_ipc_command_with_revisions(
                "set_viewport_dimension",
                json!({"dimension":"2d"}),
                Some(old),
            )
            .unwrap();
        assert_ne!(view["snapshot_omitted"], true);
        let known = bridge.with_controller(|wb| Ok(wb.revisions())).unwrap();
        let read = bridge
            .dispatch_current_with_revisions(
                "agent_tool_call",
                scoped(
                    &scope,
                    json!({"tool":"keystave_recall", "arguments":{"query":"Shared"}}),
                ),
                Some(known),
            )
            .unwrap();
        let snapshot = &read["snapshot"];
        assert!(snapshot["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["case_id"] == "external"));
        assert!(snapshot["revisions"]["scene"].as_u64().unwrap() > known.scene);
        let current = serde_json::from_value(snapshot["revisions"].clone()).unwrap();
        let delta = bridge
            .dispatch_ipc_command_with_revisions("snapshot_state", json!({}), Some(current))
            .unwrap();
        assert_eq!(delta["scene_omitted"], true);
        assert_eq!(delta["files_omitted"], true);
    }

    #[test]
    fn lock_free_reads_bypass_controller_mutex() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = Arc::new(sample_bridge(tmp.path()));
        let scope = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .unwrap();
        let rev = bridge
            .with_controller(|wb| Ok(wb.revisions()))
            .expect("initial revisions");

        let (locked_tx, locked_rx) = std::sync::mpsc::channel::<()>();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let bridge_hold = Arc::clone(&bridge);
        let holder = std::thread::spawn(move || {
            bridge_hold
                .with_controller(|_wb| {
                    locked_tx.send(()).expect("signal lock held");
                    release_rx
                        .recv_timeout(std::time::Duration::from_secs(5))
                        .expect("release lock");
                    Ok(())
                })
                .expect("with_controller holder");
        });

        locked_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("controller mutex held by background thread");

        let modes = bridge
            .dispatch_ipc_command("list_mode_library", json!({}))
            .expect("lock-free list_mode_library");
        assert_eq!(modes["snapshot_omitted"], json!(true));
        assert_eq!(modes["result"]["active_mode_id"], json!("decision_os"));
        assert!(!modes["result"]["modes"].as_array().unwrap().is_empty());

        let valid = bridge
            .dispatch_ipc_command(
                "validate_mode_draft",
                json!({
                    "yaml": "schema: 1\nid: temp_mode\nextends: decision_os\nname: { zh: \"临时\", en: \"Temp\" }\nkinds:\n  signal: { class: evidence, label: { zh: \"信号\", en: \"Signal\" } }\n"
                }),
            )
            .expect("lock-free validate_mode_draft");
        assert_eq!(valid["snapshot_omitted"], json!(true));
        assert_eq!(valid["result"]["valid"], json!(true));

        let read_doc = bridge
            .dispatch_current_with_revisions(
                "agent_tool_call",
                scoped(
                    &scope,
                    json!({
                        "tool": "keystave_read_document",
                        "arguments": { "path": "cases/2025-w-partnership.md" }
                    }),
                ),
                Some(rev),
            )
            .expect("lock-free keystave_read_document");
        assert_eq!(read_doc["snapshot_omitted"], json!(true));
        assert_eq!(
            read_doc["result"]["path"],
            json!("cases/2025-w-partnership.md")
        );
        assert!(read_doc["result"]["content"]
            .as_str()
            .is_some_and(|c| c.contains("w-partnership")));

        let recall = bridge
            .dispatch_current_with_revisions(
                "agent_tool_call",
                scoped(
                    &scope,
                    json!({
                        "tool": "keystave_recall",
                        "arguments": { "query": "W" }
                    }),
                ),
                Some(rev),
            )
            .expect("lock-free keystave_recall");
        assert_eq!(recall["snapshot_omitted"], json!(true));
        assert!(recall["result"]["nodes"]
            .as_array()
            .is_some_and(|arr| !arr.is_empty()));

        release_tx.send(()).expect("release lock");
        holder.join().expect("join holder thread");
    }

    #[test]
    fn opening_a_file_omits_the_current_scene_before_bridge_compaction() {
        let tmp = TempDir::new().unwrap();
        let mut vault = Vault::init(tmp.path()).unwrap();
        vault
            .save_source_document("sources/next.md", "Next document", None, "desktop")
            .unwrap();
        let mut wb = WorkbenchController::new(vault, 640, 360).unwrap();
        // Inspect the reply while still inside dispatch. The final compactor would
        // hide a regression that built and serialized the graph only to drop it.
        let open = |wb: &mut WorkbenchController, path: &str, known| {
            TauriHostBridge::dispatch_ipc_locked(
                wb,
                "open_markdown_file",
                json!({ "rel_path": path }),
                known,
                None,
                false,
            )
        };
        let before = wb.revisions();
        let delta = open(&mut wb, "sources/next.md", Some(before)).unwrap();
        assert_eq!(delta["scene_omitted"], true);
        assert!(delta.get("scene").is_none());
        assert_eq!(delta["active_file_path"], "sources/next.md");
        assert_eq!(delta["active_file_content"], "Next document");
        assert!(delta["vault_files"].is_array());
        assert_eq!(wb.revisions().files, before.files + 1);
        assert_eq!(wb.revisions().scene, before.scene);

        let known = wb.revisions();
        assert!(open(&mut wb, "cases/../bad.md", Some(known)).is_err());
        assert_eq!(wb.revisions(), known);
        assert_eq!(wb.active_file_path, "sources/next.md");

        // A second writer can change the graph while the controller's counters
        // still match the webview. Sync must precede the omission decision.
        let mut other = Vault::open(tmp.path()).unwrap();
        other
            .write_case_template("cases/external.md", |id| {
                format!("---\ncase_id: external\ntitle: External\n---\n\n- [fact] #{id} Added elsewhere\n")
            })
            .unwrap();
        let updated = open(&mut wb, "cases/external.md", Some(known)).unwrap();
        assert!(updated["scene"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["case_id"] == "external"));
        assert!(wb.revisions().scene > known.scene);
        assert_eq!(updated["active_file_path"], "cases/external.md");
        let full = open(&mut wb, "sources/next.md", None).unwrap();
        assert!(full["scene"]["nodes"].is_array());
    }

    #[test]
    fn delta_snapshots_omit_unchanged_scene_and_files() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        let full = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("full snapshot");
        assert!(full.get("scene").is_some());
        assert!(full.get("vault_files").is_some());
        let rev0: keystave_renderer::WorkbenchRevisions =
            serde_json::from_value(full["revisions"].clone()).expect("rev0");

        let cfg_delta = bridge
            .dispatch_current_with_revisions(
                "configure_byok_provider",
                json!({
                    "scope": "global",
                    "enabled": true,
                    "provider": "ollama",
                    "model": "",
                    "base_url": "http://127.0.0.1:11434/v1"
                }),
                Some(rev0),
            )
            .expect("configure_byok_provider delta");
        assert_eq!(cfg_delta["scene_omitted"], json!(true));
        assert_eq!(cfg_delta["files_omitted"], json!(true));
        assert!(cfg_delta.get("scene").is_none());
        assert!(cfg_delta.get("vault_files").is_none());
        assert!(cfg_delta.get("active_file_content").is_none());
        let rev1: keystave_renderer::WorkbenchRevisions =
            serde_json::from_value(cfg_delta["revisions"].clone()).expect("rev1");
        assert!(rev1.config > rev0.config);
        assert_eq!(rev1.scene, rev0.scene);
        assert_eq!(rev1.files, rev0.files);

        let snap_delta = bridge
            .dispatch_ipc_command_with_revisions("snapshot_state", json!({}), Some(rev0))
            .expect("snapshot_state delta");
        assert_eq!(snap_delta["scene_omitted"], json!(true));
        assert_eq!(snap_delta["files_omitted"], json!(true));
        assert!(snap_delta.get("scene").is_none());
        assert!(snap_delta.get("vault_files").is_none());

        let created = bridge
            .dispatch_current(
                "create_source_file",
                scoped(
                    &bridge
                        .dispatch_ipc_command("snapshot_state", json!({}))
                        .unwrap(),
                    json!({
                        "source_id": "delta-source",
                        "title": "Delta Source",
                        "content": "# Delta Source\nInitial.\n"
                    }),
                ),
            )
            .expect("create_source_file");
        let created = &created["snapshot"];
        let rev2: keystave_renderer::WorkbenchRevisions =
            serde_json::from_value(created["revisions"].clone()).expect("rev2");

        let saved_delta = bridge
            .dispatch_current_with_revisions(
                "save_markdown_file",
                json!({
                    "project_id": created["active_project_id"],
                    "project_root": created["active_project_root"],
                    "branch_id": created["active_branch_id"],
                    "expected_content": created["active_file_content"],
                    "rel_path": "sources/delta-source.md",
                    "content": "# Delta Source\nUpdated content.\n"
                }),
                Some(rev2),
            )
            .expect("save_markdown_file delta");
        assert_eq!(saved_delta["scene_omitted"], json!(true));
        assert!(saved_delta.get("scene").is_none());
        assert!(saved_delta.get("files_omitted").is_none());
        assert_eq!(
            saved_delta["active_file_content"],
            json!("# Delta Source\nUpdated content.\n")
        );
    }

    #[test]
    fn clear_mutation_log_ipc_empties_history_and_preserves_scene_nodes() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        bridge
            .dispatch_current(
                "submit_cmd_k_dump",
                json!({ "raw_text": "记录关键推演事实 #f-clear-1" }),
            )
            .expect("submit_cmd_k_dump");
        let before = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .expect("snapshot_state before clear");
        let node_count_before = before["scene"]["nodes"]
            .as_array()
            .expect("nodes array")
            .len();
        assert!(!before["overview"]["recent_mutations"]
            .as_array()
            .expect("mutations array")
            .is_empty());

        let cleared = bridge
            .dispatch_current(
                "clear_mutation_log",
                scoped(
                    &bridge
                        .dispatch_ipc_command("snapshot_state", json!({}))
                        .unwrap(),
                    json!({}),
                ),
            )
            .expect("clear_mutation_log");
        assert!(cleared["overview"]["recent_mutations"]
            .as_array()
            .expect("mutations array")
            .is_empty());
        assert_eq!(
            cleared["scene"]["nodes"]
                .as_array()
                .expect("nodes array")
                .len(),
            node_count_before
        );
    }

    #[test]
    fn what_if_pure_chinese_titles_allocate_distinct_ascii_slugs() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        let snap1 = bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "方案一",
                    "pivot_node_id": "#f-101",
                    "title": "纯中文方案一",
                    "hypothesis": "假设需求降速"
                }),
            )
            .expect("first pure-Chinese what-if");
        assert_eq!(snap1["snapshot"]["active_branch_id"], "what-if/scenario-1");
        assert_eq!(snap1["result"]["branch_id"], "what-if/scenario-1");

        let snap2 = bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "",
                    "pivot_node_id": "#f-101",
                    "title": "纯中文方案二",
                    "hypothesis": "假设供应链延期"
                }),
            )
            .expect("second pure-Chinese what-if");
        assert_eq!(snap2["snapshot"]["active_branch_id"], "what-if/scenario-2");
        assert_eq!(snap2["result"]["branch_id"], "what-if/scenario-2");

        let details = snap2["snapshot"]["overview"]["what_if_details"]
            .as_array()
            .expect("what_if_details");
        let titles: Vec<&str> = details.iter().filter_map(|d| d["title"].as_str()).collect();
        assert!(titles.contains(&"纯中文方案一"), "titles={titles:?}");
        assert!(titles.contains(&"纯中文方案二"), "titles={titles:?}");
    }

    #[test]
    fn what_if_cross_case_pivot_resolves_pivot_case_id_and_initial_relation() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "case-secondary",
                    "branch_id": "main",
                    "node": {
                        "id": "s-1",
                        "kind": "fact",
                        "event_time": "2026-10-01",
                        "content": "Baseline assumption"
                    }
                }),
            )
            .expect("upsert s-1");
        bridge
            .dispatch_current(
                "upsert_structured_node",
                json!({
                    "case_id": "case-secondary",
                    "branch_id": "main",
                    "node": {
                        "id": "s-2",
                        "kind": "outcome",
                        "event_time": "2026-10-02",
                        "content": "Downstream effect",
                        "causes": ["#s-1"]
                    }
                }),
            )
            .expect("upsert s-2");
        bridge
            .dispatch_ipc_command(
                "open_markdown_file",
                json!({ "rel_path": "cases/2025-w-partnership.md" }),
            )
            .expect("focus primary case");

        let snap = bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "test-s1",
                    "pivot_node_id": "#s-1",
                    "title": "Secondary Pivot Test",
                    "hypothesis": "If #s-1 fails",
                    "initial_relation": "falsifies"
                }),
            )
            .expect("create cross-case falsifies branch");

        let snap = &snap["snapshot"];
        assert_eq!(snap["active_branch_id"], "what-if/test-s1");
        let details = snap["overview"]["what_if_details"]
            .as_array()
            .expect("what_if_details");
        let created_detail = details
            .iter()
            .find(|d| d["branch_id"] == "what-if/test-s1")
            .expect("created detail");
        assert_eq!(created_detail["case_id"], "case-secondary");
        assert_eq!(created_detail["node_count"], 1);

        let nodes = snap["scene"]["nodes"].as_array().expect("nodes");
        assert!(
            nodes
                .iter()
                .any(|n| n["branch_id"] == "what-if/test-s1" && n["node_id"] == "w-hyp-01"),
            "expected w-hyp-01 node"
        );
        assert!(
            !nodes
                .iter()
                .any(|n| n["branch_id"] == "what-if/test-s1" && n["node_id"] == "w-dec-01"),
            "expected optional decision node to be omitted when decision_content is not provided"
        );
        assert_eq!(
            nodes
                .iter()
                .find(|n| n["branch_id"] == "what-if/test-s1" && n["node_id"] == "s-1")
                .and_then(|n| n["status"].as_str()),
            Some("falsified")
        );
        assert_eq!(
            nodes
                .iter()
                .find(|n| n["branch_id"] == "what-if/test-s1" && n["node_id"] == "s-2")
                .and_then(|n| n["status"].as_str()),
            Some("stale")
        );
        assert_eq!(
            nodes
                .iter()
                .find(|n| n["branch_id"] == "main" && n["node_id"] == "s-1")
                .and_then(|n| n["status"].as_str()),
            Some("active")
        );
    }

    #[test]
    fn what_if_p2_update_meta_clone_and_multi_edge_rich_step() {
        let tmp = TempDir::new().expect("tempdir");
        let bridge = sample_bridge(tmp.path());

        bridge
            .dispatch_current(
                "create_what_if_branch",
                json!({
                    "branch_slug": "rich-plan",
                    "pivot_node_id": "#d-401",
                    "title": "初始方案",
                    "hypothesis": "初始假设",
                    "decision_content": "先签署阶段协议"
                }),
            )
            .expect("create branch");

        let step_snap = bridge
            .dispatch_current(
                "upsert_what_if_node",
                json!({
                    "branch_id": "what-if/rich-plan",
                    "kind": "outcome",
                    "content": "多因素沙盒演进",
                    "event_time": "2027-02-01",
                    "entities": ["张三", "李四"],
                    "sources": ["sources/memo.md#L1-L4"],
                    "causes": ["#d-401"],
                    "supports": ["#f-101"],
                    "falsifies": ["#i-201"]
                }),
            )
            .expect("upsert rich sandbox step");
        assert!(
            step_snap["snapshot"]["scene"]["edges"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| {
                    e["branch_id"] == "what-if/rich-plan"
                        && e["relation"] == "SUPPORTS"
                        && e["source_id"] == "f-101"
                }),
            "expected multi-edge SUPPORTS preserved in scene"
        );
        assert!(
            step_snap["snapshot"]["scene"]["edges"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| {
                    e["branch_id"] == "what-if/rich-plan"
                        && e["relation"] == "FALSIFIES"
                        && e["target_id"] == "i-201"
                }),
            "expected multi-edge FALSIFIES preserved in scene"
        );

        let updated = bridge
            .dispatch_current(
                "update_what_if_branch_meta",
                json!({
                    "branch_id": "what-if/rich-plan",
                    "title": "修订后方案名",
                    "hypothesis": "修订后的未来推演前提"
                }),
            )
            .expect("update meta");
        let updated_detail = updated["overview"]["what_if_details"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["branch_id"] == "what-if/rich-plan")
            .expect("updated detail");
        assert_eq!(updated_detail["title"], "修订后方案名");
        assert_eq!(updated_detail["hypothesis"], "修订后的未来推演前提");

        let cloned = bridge
            .dispatch_current(
                "clone_what_if_branch",
                json!({ "source_branch_id": "what-if/rich-plan" }),
            )
            .expect("clone branch");
        assert_eq!(cloned["active_branch_id"], "what-if/rich-plan-copy");
        let clone_detail = cloned["overview"]["what_if_details"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["branch_id"] == "what-if/rich-plan-copy")
            .expect("cloned detail");
        assert_eq!(clone_detail["title"], "修订后方案名 (Copy)");
        assert_eq!(clone_detail["node_count"], 3);
    }

    #[test]
    fn no_active_project_mcp_rpc_shares_dual_era_dispatcher_and_ignores_notifications() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_home = tmp.path().join("ks-home");
        let bridge = TauriHostBridge::open_workspace(ks_home, None, 1280, 720).expect("workspace");

        // Legacy `initialize` works identically with `serverInfo.name == "keystave-mcp"`
        let init = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:cursor",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": { "protocolVersion": "2025-11-25", "capabilities": {} }
                    }
                }),
            )
            .expect("initialize");
        assert_eq!(
            init["rpc_response"]["result"]["protocolVersion"],
            "2025-11-25"
        );
        assert_eq!(
            init["rpc_response"]["result"]["serverInfo"]["name"],
            "keystave-mcp"
        );
        assert!(init["rpc_response"]["result"]["capabilities"]["prompts"].is_object());
        assert_eq!(init["snapshot"]["system_tray"]["mcp_call_count"], 1);

        // Notification yields null rpc_response without bumping `mcp_call_count`
        let notif = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:cursor",
                    "rpc": { "jsonrpc": "2.0", "method": "notifications/initialized" }
                }),
            )
            .expect("notification");
        assert!(notif["rpc_response"].is_null());
        assert_eq!(notif["snapshot"]["system_tray"]["mcp_call_count"], 1);

        // 2026-07-28 `server/discover` & unsupported version code `-32022` stay consistent
        let discover = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:modern",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "server/discover",
                        "params": { "_meta": mcp_meta() }
                    }
                }),
            )
            .expect("discover");
        assert_eq!(
            discover["rpc_response"]["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]
                ["name"],
            "keystave-mcp"
        );
        let bad_ver = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:modern",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/list",
                        "params": {
                            "_meta": {
                                "io.modelcontextprotocol/protocolVersion": "2099-01-01",
                                "io.modelcontextprotocol/clientCapabilities": {}
                            }
                        }
                    }
                }),
            )
            .expect("bad version");
        assert_eq!(bad_ver["rpc_response"]["error"]["code"], -32022);

        // `tools/call` without an open project returns friendly `isError: true`
        let tool = bridge
            .dispatch_current(
                "dispatch_builtin_mcp_rpc",
                json!({
                    "agent_name": "mcp:cursor",
                    "rpc": {
                        "jsonrpc": "2.0",
                        "id": 4,
                        "method": "tools/call",
                        "params": { "name": "keystave_overview", "arguments": {} }
                    }
                }),
            )
            .expect("tool");
        assert_eq!(tool["rpc_response"]["result"]["isError"], true);
        assert!(tool["rpc_response"]["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("No project directory"));
    }

    #[test]
    fn semantic_recall_ipc_runs_lock_free_and_stores_key_in_host_secrets() {
        let tmp = TempDir::new().expect("tempdir");
        let ks_home = tmp.path().join("ks-home");
        let proj = tmp.path().join("proj");
        drop(keystave_core::fixtures::init_with_w_partnership_sample(&proj).expect("sample vault"));
        let bridge = TauriHostBridge::open_workspace(ks_home, Some(&proj), 1280, 720)
            .expect("open workspace bridge");

        // Hold the WorkbenchController mutex on the test thread to PROVE semantic_recall_* IPC
        // never blocks on controller lock!
        let _controller_lock = bridge.controller.lock().expect("lock controller");

        let st = bridge
            .dispatch_ipc_command("semantic_recall_status", json!({}))
            .expect("lock-free semantic_recall_status");
        assert_eq!(st["snapshot_omitted"], json!(true));
        // Round-3 P1-3: lock-free semantic replies must omit `revisions` to avoid HUD watermark poisoning
        assert!(st.get("revisions").is_none());
        assert_eq!(st["result"]["enabled"], json!(false));
        assert_eq!(st["result"]["has_embedding_api_key"], json!(false));

        // Round-3 P1-5: refusing to save an unbound key when saved provider is Ollama and no `base_url` is given
        assert!(bridge
            .dispatch_current(
                "semantic_recall_set_api_key",
                json!({ "api_key": "sk-unbound-rejected" }),
            )
            .is_err());

        let saved = bridge
            .dispatch_current(
                "semantic_recall_set_api_key",
                json!({
                    "api_key": "sk-lockfree-embed-test",
                    "base_url": "https://api.openai.com/v1"
                }),
            )
            .expect("lock-free semantic_recall_set_api_key with valid origin");
        assert_eq!(saved["result"]["saved"], json!(true));
        assert_eq!(saved["result"]["has_embedding_api_key"], json!(true));

        // Unsaved `settings_override` to a different provider/endpoint must NOT report `dedicated_secret` (anti-exfiltration!)
        let st_unsaved = bridge
            .dispatch_ipc_command(
                "semantic_recall_status",
                json!({
                    "settings_override": {
                        "provider": "openai_compat",
                        "baseUrl": "https://api.openai.com/v1",
                        "model": "text-embedding-3-small"
                    }
                }),
            )
            .expect("status with unsaved override");
        assert_eq!(st_unsaved["result"]["recommended_min_score"], json!(0.30));
        assert_eq!(st_unsaved["result"]["has_embedding_api_key"], json!(true));
        assert_eq!(st_unsaved["result"]["effective_key_source"], json!("none"));

        // Disabled plugin must reject `semantic_recall_sync` even when override passes `enabled: true`
        let disabled_sync = bridge.dispatch_current(
            "semantic_recall_sync",
            json!({
                "wait": true,
                "settings_override": {
                    "enabled": true,
                    "provider": "openai_compat",
                    "baseUrl": "https://api.openai.com/v1"
                }
            }),
        );
        assert!(disabled_sync.is_err());

        // Release controller lock, persist valid `openai_compat` config to `plugins.json`, then
        // re-lock controller and verify lock-free `semantic_recall_status` reports `dedicated_secret`.
        drop(_controller_lock);
        let ks_home = bridge.read_context.read().unwrap().home_dir.clone();
        std::fs::write(
            ks_home.join("plugins.json"),
            serde_json::to_string_pretty(&json!({
                "version": 1,
                "enabled_map": { "ext.semantic-recall": false },
                "settings": {
                    "ext.semantic-recall": {
                        "provider": "openai_compat",
                        "baseUrl": "https://api.openai.com/v1",
                        "model": "text-embedding-3-small"
                    }
                },
                "kv": {}
            }))
            .unwrap(),
        )
        .expect("write plugins.json");
        bridge.notify_plugin_state_saved();

        let _controller_lock2 = bridge.controller.lock().expect("re-lock controller");
        let st_after = bridge
            .dispatch_ipc_command("semantic_recall_status", json!({}))
            .expect("status after saving config + key");
        assert_eq!(st_after["result"]["has_embedding_api_key"], json!(true));
        assert_eq!(
            st_after["result"]["effective_key_source"],
            json!("dedicated_secret")
        );

        // Round-4 P2-1: explicit invalid `base_url` must fail loudly rather than silently
        // falling back to the previously saved OpenAI origin.
        assert!(bridge
            .dispatch_current(
                "semantic_recall_set_api_key",
                json!({
                    "api_key": "sk-bad-explicit-url",
                    "base_url": "http://127.0.0.1:"
                }),
            )
            .is_err());
        assert!(bridge
            .dispatch_current(
                "semantic_recall_set_api_key",
                json!({
                    "api_key": "sk-bad-space-url",
                    "base_url": "https://a b/v1"
                }),
            )
            .is_err());

        let cleared = bridge
            .dispatch_current("semantic_recall_set_api_key", json!({ "api_key": "" }))
            .expect("clear embedding key");
        assert_eq!(cleared["result"]["has_embedding_api_key"], json!(false));

        // Round-4 P1-1: bridge whose `home_dir` points inside a project folder refuses writing secrets
        let colocated_proj = tmp.path().join("colocated-proj");
        drop(
            keystave_core::fixtures::init_with_w_partnership_sample(&colocated_proj)
                .expect("colocated sample"),
        );
        let colocated_bridge =
            TauriHostBridge::open_or_init(&colocated_proj, 1280, 720).expect("open_or_init");
        assert!(colocated_bridge
            .dispatch_current(
                "semantic_recall_set_api_key",
                json!({
                    "api_key": "sk-never-in-project",
                    "base_url": "https://api.openai.com/v1"
                }),
            )
            .is_err());

        // Disabled -> semantic_recall_seeds returns empty cleanly without network
        let seeds = bridge
            .dispatch_ipc_command(
                "semantic_recall_seeds",
                json!({ "query": "performance bottleneck", "branch_id": "main" }),
            )
            .expect("lock-free semantic_recall_seeds");
        assert_eq!(seeds["result"]["seeds"], json!([]));
    }

    #[test]
    fn semantic_indexer_preserves_active_rebuild_and_drains_multi_project_queue() {
        let tmp = TempDir::new().expect("tempdir");
        let ks_home = tmp.path().join("ks-home");
        let proj_a_raw = tmp.path().join("proj-a");
        let proj_b_raw = tmp.path().join("proj-b");
        std::fs::create_dir_all(&ks_home).unwrap();
        std::fs::create_dir_all(&proj_a_raw).unwrap();
        std::fs::create_dir_all(&proj_b_raw).unwrap();
        let proj_a = SemanticIndexerState::canonical_project_path(&proj_a_raw);
        let proj_b = SemanticIndexerState::canonical_project_path(&proj_b_raw);

        let indexer = Arc::new(SemanticIndexerState::default());
        // Simulate an active `force_rebuild` on `proj_a` and verify routine auto-sync (P1-5)
        // does NOT set its cancel flag or downgrade it, preempting duplicate `force_rebuild=true`
        // does NOT queue back-to-back rebuilds (Round-5 P2-1), while secondary cross-project
        // scheduling queues `proj_b` without cancelling `proj_a`.
        let fake_cancel = Arc::new(AtomicBool::new(false));
        {
            let mut g = indexer.inner.lock().unwrap();
            g.worker_running = true;
            g.in_progress = true;
            g.active_project = Some(proj_a.clone());
            g.active_force_rebuild = true;
            g.active_cancel = Some(Arc::clone(&fake_cancel));
        }
        // Round-5 P2-1: duplicate preempting `force_rebuild=true` while rebuild is active is a no-op
        indexer.schedule(proj_a_raw.clone(), ks_home.clone(), None, true, true);
        assert!(
            !fake_cancel.load(Ordering::Relaxed),
            "duplicate force_rebuild while rebuild is active must not cancel active rebuild"
        );
        assert!(
            indexer.inner.lock().unwrap().pending_jobs.is_empty(),
            "duplicate force_rebuild while rebuild is active must not enqueue back-to-back rebuild"
        );
        // Round-5 P2-3: raw un-canonicalized path matches canonicalized active project in `status_for`
        assert!(indexer.status_for(Some(&proj_a_raw)).0);

        indexer.schedule(proj_a_raw.clone(), ks_home.clone(), None, false, true);
        assert!(
            !fake_cancel.load(Ordering::Relaxed),
            "routine incremental auto-sync must not cancel an active same-project rebuild"
        );
        indexer.schedule(proj_b_raw.clone(), ks_home.clone(), None, false, false);
        assert!(
            !fake_cancel.load(Ordering::Relaxed),
            "secondary cross-project sync must not cancel the active project's sync"
        );
        {
            let g = indexer.inner.lock().unwrap();
            assert!(
                g.pending_jobs.iter().any(|j| j.project_root == proj_b),
                "secondary project must remain queued in VecDeque"
            );
        }
        // Round-4 P2-2: non-preempting `force_rebuild = true` upgrades an already-queued
        // incremental job in place without cancelling `proj_a`, and enqueues a trailing rebuild
        // when an incremental sync is active on the same project.
        indexer.schedule(proj_b_raw.clone(), ks_home.clone(), None, true, false);
        assert!(
            !fake_cancel.load(Ordering::Relaxed),
            "upgrading queued secondary job to force_rebuild must not cancel active job"
        );
        {
            let g = indexer.inner.lock().unwrap();
            let b_job = g
                .pending_jobs
                .iter()
                .find(|j| j.project_root == proj_b)
                .expect("proj_b queued");
            assert!(
                b_job.force_rebuild,
                "already-queued incremental job must upgrade to force_rebuild=true"
            );
        }
        // Now mark active `proj_a` as incremental (`active_force_rebuild = false`) and schedule a
        // non-preempting `force_rebuild = true` for `proj_a` -> must queue a trailing rebuild!
        {
            let mut g = indexer.inner.lock().unwrap();
            g.active_force_rebuild = false;
            g.pending_jobs.retain(|j| j.project_root != proj_a);
        }
        indexer.schedule(proj_a_raw.clone(), ks_home.clone(), None, true, false);
        assert!(
            !fake_cancel.load(Ordering::Relaxed),
            "non-preempting trailing force_rebuild must not cancel active incremental sync"
        );
        {
            let g = indexer.inner.lock().unwrap();
            let a_job = g
                .pending_jobs
                .iter()
                .find(|j| j.project_root == proj_a)
                .expect("trailing proj_a rebuild queued");
            assert!(a_job.force_rebuild);
        }
        // Reset fake active worker state and schedule real disabled-plugin jobs to verify the
        // worker exits atomically with `worker_running == false` and `in_progress == false` (P1-1).
        {
            let mut g = indexer.inner.lock().unwrap();
            g.worker_running = false;
            g.in_progress = false;
            g.active_project = None;
            g.active_force_rebuild = false;
            g.active_cancel = None;
            g.pending_jobs.clear();
        }
        indexer.schedule(proj_a.clone(), ks_home.clone(), None, false, true);
        indexer.schedule(proj_b.clone(), ks_home.clone(), None, false, false);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            let (in_prog_a, _) = indexer.status_for(Some(&proj_a));
            let (in_prog_b, _) = indexer.status_for(Some(&proj_b));
            let running = indexer.inner.lock().unwrap().worker_running;
            if !in_prog_a && !in_prog_b && !running {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "semantic indexer must drain queue and clear worker_running without lost wakeup"
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
}
