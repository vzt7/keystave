//! Authoritative persistence format and schema versions (`docs/arch/storage-and-bitemporal.md`, `docs/standards/schemas-and-modes.md`).
//! Every artifact format starts at `1` and increments independently of the application semver.

/// Project-level Markdown AST & directory layout format stored in `.keystave/project.json`.
pub const PROJECT_FORMAT: u32 = 1;

/// Schema version of `.keystave/modes/*.yml` and `~/.keystave/modes/*.yml`.
pub const MODE_SCHEMA: u32 = 1;

/// Schema version of `.keystave/themes/*.yml` and `~/.keystave/themes/*.yml`.
pub const THEME_SCHEMA: u32 = 1;

/// `PRAGMA user_version` of `.keystave/graph.sqlite`.
pub const GRAPH_DB_VERSION: i32 = 1;

/// Schema version of `<project_dir>/.keystave/config.toml`.
pub const PROJECT_CONFIG_SCHEMA: u32 = 1;

/// Transcript metadata version in `.keystave/agent-sessions/<branch>/<id>.jsonl`.
pub const SESSION_VERSION: u32 = 1;

/// Global plugins.json and per-project plugin-state.json.
pub const PLUGIN_STORAGE_VERSION: u32 = 1;
