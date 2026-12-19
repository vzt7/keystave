//! The Keystave desktop host's workbench: the multi-project state machine
//! ([`WorkbenchController`]) the Tauri IPC commands drive, and the host-side canvas state it
//! reports ([`SceneView`]). Rendering happens in the webview; this crate holds no GPU resources.

pub mod camera;
pub mod scene_view;
pub mod theme;
pub mod workbench;

pub use camera::CameraRig;
pub use scene_view::{date_to_day_index, FrameTelemetry, SceneView};
pub use theme::VisualTheme;
pub use workbench::{
    write_project_meta_json, AppRuntimeMode, BuiltinMcpDispatchResult, ByokConfigSnapshot,
    ByokRouterView, CmdKDumpResult, CreatedDocument, LiveGrowthTelemetry,
    ProjectDirectoryInspection, ProjectSummary, SystemTrayStatusSnapshot, ThemeSwitchTelemetry,
    UndoRefreshResult, VaultFileEntry, WhatIfStepExtras, WorkbenchController, WorkbenchHudSnapshot,
    WorkbenchRevisions,
};
