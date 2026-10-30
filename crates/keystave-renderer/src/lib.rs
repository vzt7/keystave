pub mod atlas;
pub mod camera;
pub mod renderer;
pub mod shaders;
pub mod theme;
pub mod workbench;

pub use atlas::{
    CardAtlasSlot, CardTextureAtlas, ATLAS_COLS, ATLAS_HEIGHT, ATLAS_ROWS, ATLAS_WIDTH,
    CARD_SLOT_HEIGHT, CARD_SLOT_WIDTH,
};
pub use camera::CameraRig;
pub use renderer::{
    date_to_day_index, FrameRenderTelemetry, GpuVertex, KeystaveWgpuRenderer, SceneUniforms,
};
pub use theme::VisualTheme;
pub use workbench::{
    write_project_meta_json, AppRuntimeMode, BuiltinMcpDispatchResult, ByokConfigSnapshot,
    ByokRouterView, CmdKDumpResult, LiveGrowthTelemetry, ProjectSummary, SystemTrayStatusSnapshot,
    ThemeSwitchTelemetry, UndoRefreshResult, VaultFileEntry, WorkbenchController,
    WorkbenchHudSnapshot,
};
