//! Built-in assistant transcripts: one JSONL file per branch of a project, under
//! `<project root>/.keystave/agent-sessions/`, one pi transcript message per line.
//!
//! The webview names a branch, never a path: the file name is the percent-encoded branch id,
//! so `what-if/<slug>` cannot escape the folder. The folder carries its own `.gitignore` (`*`),
//! because a vault's `.gitignore` only lists the files it knew about when it was created and
//! transcripts can hold anything the user discussed. Writes go to a temp file and are renamed
//! into place, so a crash never leaves half a transcript.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde_json::Value;

pub const SESSIONS_DIR: &str = ".keystave/agent-sessions";
/// A saved transcript is capped; the webview trims older turns before it gets near this.
pub const MAX_SESSION_BYTES: usize = 8 * 1024 * 1024;
const MAX_BRANCH_ID_CHARS: usize = 200;

/// `<project root>/.keystave/agent-sessions/<percent-encoded branch id>.jsonl`
pub fn session_file(project_root: &Path, branch_id: &str) -> Result<PathBuf> {
    let branch_id = branch_id.trim();
    if branch_id.is_empty() || branch_id.chars().count() > MAX_BRANCH_ID_CHARS {
        bail!("invalid branch id");
    }
    let mut name = String::new();
    for byte in branch_id.bytes() {
        if byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_' {
            name.push(byte as char);
        } else {
            name.push_str(&format!("%{byte:02X}"));
        }
    }
    Ok(project_root
        .join(SESSIONS_DIR)
        .join(format!("{name}.jsonl")))
}

/// The saved transcript of a branch; empty when none was saved. Unreadable lines are skipped.
pub fn load(project_root: &Path, branch_id: &str) -> Result<Vec<Value>> {
    let path = session_file(project_root, branch_id)?;
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    Ok(text
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(is_message)
        .collect())
}

/// Replaces the branch's transcript; an empty one removes the file.
pub fn save(project_root: &Path, branch_id: &str, messages: &[Value]) -> Result<()> {
    let path = session_file(project_root, branch_id)?;
    if messages.is_empty() {
        return match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        };
    }
    if !messages.iter().all(is_message) {
        bail!("every transcript entry must be an object with a string `role`");
    }
    let mut body = String::new();
    for message in messages {
        body.push_str(&serde_json::to_string(message)?);
        body.push('\n');
    }
    if body.len() > MAX_SESSION_BYTES {
        bail!("transcript is larger than {MAX_SESSION_BYTES} bytes");
    }

    let dir = path.parent().context("session file has a folder")?;
    fs::create_dir_all(dir)?;
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        fs::write(
            &ignore,
            "# Assistant transcripts stay on this machine.\n*\n",
        )?;
    }
    let tmp = path.with_extension("jsonl.tmp");
    let mut file = fs::File::create(&tmp)?;
    file.write_all(body.as_bytes())?;
    file.sync_all()?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

fn is_message(value: &Value) -> bool {
    value.get("role").is_some_and(Value::is_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn branch_ids_become_flat_file_names() {
        let root = Path::new("/vault/p");
        assert_eq!(
            session_file(root, "main").unwrap(),
            root.join(".keystave/agent-sessions/main.jsonl")
        );
        assert_eq!(
            session_file(root, "what-if/escrow_v2").unwrap(),
            root.join(".keystave/agent-sessions/what-if%2Fescrow_v2.jsonl")
        );
        let traversal = session_file(root, "../../etc/passwd").unwrap();
        assert_eq!(traversal.parent().unwrap(), root.join(SESSIONS_DIR));
        assert!(session_file(root, "").is_err());
        assert!(session_file(root, &"x".repeat(201)).is_err());
    }

    #[test]
    fn transcripts_round_trip_and_ignore_themselves() {
        let tmp = tempfile::tempdir().expect("tempdir");
        assert!(
            load(tmp.path(), "main").unwrap().is_empty(),
            "nothing saved yet"
        );

        let messages = vec![
            json!({ "role": "user", "content": "这个决定还成立吗？", "timestamp": 1 }),
            json!({ "role": "assistant", "content": [{ "type": "text", "text": "**成立**" }] }),
        ];
        save(tmp.path(), "what-if/escrow", &messages).unwrap();
        assert_eq!(load(tmp.path(), "what-if/escrow").unwrap(), messages);
        assert!(
            load(tmp.path(), "main").unwrap().is_empty(),
            "branches are separate"
        );

        let ignore = fs::read_to_string(tmp.path().join(SESSIONS_DIR).join(".gitignore")).unwrap();
        assert!(ignore.lines().any(|l| l == "*"));
        assert!(!tmp
            .path()
            .join(SESSIONS_DIR)
            .join("what-if%2Fescrow.jsonl.tmp")
            .exists());

        save(tmp.path(), "what-if/escrow", &[]).unwrap();
        assert!(load(tmp.path(), "what-if/escrow").unwrap().is_empty());
        save(tmp.path(), "what-if/escrow", &[]).unwrap();
    }

    #[test]
    fn malformed_entries_are_refused_or_skipped() {
        let tmp = tempfile::tempdir().expect("tempdir");
        assert!(save(tmp.path(), "main", &[json!({ "content": "no role" })]).is_err());
        assert!(save(tmp.path(), "main", &[json!("text")]).is_err());

        let file = session_file(tmp.path(), "main").unwrap();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            "{\"role\":\"user\",\"content\":\"ok\"}\nnot json\n{\"x\":1}\n",
        )
        .unwrap();
        assert_eq!(
            load(tmp.path(), "main").unwrap(),
            vec![json!({ "role": "user", "content": "ok" })]
        );
    }

    #[test]
    fn oversized_transcripts_are_refused() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let huge = json!({ "role": "user", "content": "x".repeat(MAX_SESSION_BYTES) });
        assert!(save(tmp.path(), "main", &[huge]).is_err());
        assert!(!session_file(tmp.path(), "main").unwrap().exists());
    }
}
