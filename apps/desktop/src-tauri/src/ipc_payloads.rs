use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use keystave_core::{CanvasThemeDraft, CanvasThemeName, UpsertNodeInput};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

pub(crate) fn parse_payload<T: Payload>(command: &str, payload: Value) -> Result<T> {
    if command != T::COMMAND {
        bail!(
            "IPC payload for {} cannot be used for {command}",
            T::COMMAND
        );
    }
    let normalized = if payload.is_null() {
        json!({})
    } else {
        payload
    };
    serde_json::from_value(normalized)
        .with_context(|| format!("Invalid IPC payload for '{command}'"))
}

pub(crate) trait Payload: DeserializeOwned {
    const COMMAND: &'static str;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Access {
    Project,
    Workspace,
    Global,
    View,
    Read,
    Agent,
    Mcp,
    Provider,
}

// Bind the wire name to its exact Serde type. The test table below also covers
// payload-free commands, without putting strings or reflection on the hot path.
macro_rules! ipc_contract {
    ($($access:ident $command:ident $($name:ident { $($(#[$attr:meta])* $field:ident : $ty:ty,)* })?
        => $result:ident [$($domain:ident),*];)*) => {
        $($(
            #[derive(Debug, Deserialize)]
            pub(crate) struct $name {
                $($(#[$attr])* pub $field: $ty,)*
            }

            impl Payload for $name {
                const COMMAND: &'static str = stringify!($command);
            }
        )?)*

        pub(crate) fn access(command: &str) -> Result<Access> {
            match command {
                $(stringify!($command) => Ok(Access::$access),)*
                _ => bail!("Unknown IPC command '{command}'"),
            }
        }

        #[cfg(test)]
        pub(crate) fn contract(command: &str) -> (&'static str, &'static [&'static str]) {
            match command {
                $(stringify!($command) => (stringify!($result), &[$(stringify!($domain)),*]),)*
                _ => panic!("unregistered IPC command {command}"),
            }
        }
    };
}

include!("ipc_contract.generated.rs");

pub(crate) fn require_branch_id<'a>(
    branch_id: Option<&'a str>,
    branch_slug: Option<&'a str>,
) -> Result<&'a str> {
    branch_id
        .or(branch_slug)
        .filter(|s| !s.trim().is_empty())
        .context("Missing 'branch_id' string: name the what-if branch")
}

impl MoveSourceEntryPayload {
    /// Resolves either canonical `{ from_rel, to_rel }` or legacy
    /// `{ from_rel_path, to_dir, new_name? }` into `(from_rel, to_rel)`.
    pub(crate) fn resolve_paths(self) -> Result<(String, String)> {
        let from_rel = self
            .from_rel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("Missing 'from_rel' string")?
            .to_string();

        if let Some(to_rel) = self
            .to_rel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok((from_rel, to_rel.to_string()));
        }

        if self.to_dir.is_some() || self.new_name.is_some() {
            let clean_from = from_rel.replace('\\', "/");
            let clean_from = clean_from.trim_matches('/');
            let fallback_leaf = clean_from
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .context("Missing 'to_rel' string")?;
            let leaf = match self
                .new_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(name) => {
                    if name.contains('/') || name.contains('\\') || name == "." || name == ".." {
                        bail!("Invalid source entry name `{name}`");
                    }
                    name
                }
                None => fallback_leaf,
            };
            let raw_dir = self.to_dir.as_deref().unwrap_or("").replace('\\', "/");
            let trimmed_dir = raw_dir.trim_matches('/');
            let sub_dir = if trimmed_dir == "sources" {
                ""
            } else {
                trimmed_dir.strip_prefix("sources/").unwrap_or(trimmed_dir)
            };
            let to_rel = if sub_dir.is_empty() {
                format!("sources/{leaf}")
            } else {
                format!("sources/{sub_dir}/{leaf}")
            };
            return Ok((from_rel, to_rel));
        }

        bail!("Missing 'to_rel' string")
    }
}
