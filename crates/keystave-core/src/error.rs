use std::path::PathBuf;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum KeystaveError {
    #[error("Vault not initialized at {0}. Run `keystave init` first.")]
    VaultNotInitialized(PathBuf),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("YAML error: {0}")]
    Yaml(#[from] serde_yaml::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("TOML serialization error: {0}")]
    TomlSer(#[from] toml::ser::Error),

    #[error("TOML deserialization error: {0}")]
    TomlDe(#[from] toml::de::Error),

    #[error("AST parse error at line {line}: {message}")]
    AstParse { line: usize, message: String },

    #[error("Node not found: {0}")]
    NodeNotFound(String),

    #[error("Case not found: {0}")]
    CaseNotFound(String),

    #[error("Nothing to undo in mutation_log")]
    NothingToUndo,

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Unable to read the configuration. Check config.toml.")]
    UnreadableProjectConfig,

    #[error("Secret store error: {0}")]
    SecretStore(String),
}

pub type Result<T> = std::result::Result<T, KeystaveError>;
