//! Built-in assistant conversations: per branch of a project, any number of conversations, each a
//! JSONL file under `<project root>/.keystave/agent-sessions/<branch>/<conversation id>.jsonl`.
//!
//! A file holds one pi transcript message per line, optionally preceded by a meta line
//! `{"conversation":{"title":"…"}}` (it has no `role`, so it is never read as a message). A
//! conversation without a stored title is listed under its first question.
//!
//! The webview names a branch and a conversation id, never a path: the branch folder is the
//! percent-encoded branch id, so `what-if/<slug>` cannot escape, and conversation ids are short
//! `[A-Za-z0-9_-]` tokens. The sessions folder carries its own `.gitignore` (`*`), because a vault's
//! `.gitignore` only lists the files it knew about when it was created and transcripts can hold
//! anything the user discussed. Writes go to a temp file and are renamed into place, so a crash
//! never leaves half a transcript.
//!
//! Before conversations existed a branch had one transcript, `<branch>.jsonl`; it becomes the
//! branch's `default` conversation the first time the branch is touched.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};

pub const SESSIONS_DIR: &str = ".keystave/agent-sessions";
/// The conversation a branch starts with (and the one a pre-conversation transcript becomes).
pub const DEFAULT_CONVERSATION: &str = "default";
/// A saved transcript is capped; the webview trims older turns before it gets near this.
pub const MAX_SESSION_BYTES: usize = 8 * 1024 * 1024;
const MAX_BRANCH_ID_CHARS: usize = 200;
const MAX_CONVERSATION_ID_CHARS: usize = 64;
const MAX_TITLE_CHARS: usize = 120;
/// How many lines a listing reads looking for the first question of an untitled conversation.
const TITLE_SCAN_LINES: usize = 8;

/// One conversation of a branch, as the conversation menu lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConversationSummary {
    pub id: String,
    /// The stored title, else the first question; empty when neither exists.
    pub title: String,
    /// Last write, in milliseconds since the Unix epoch.
    pub updated_at_ms: u64,
}

fn encode_branch(branch_id: &str) -> Result<String> {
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
    Ok(name)
}

fn check_conversation_id(conversation_id: &str) -> Result<()> {
    let valid = !conversation_id.is_empty()
        && conversation_id.len() <= MAX_CONVERSATION_ID_CHARS
        && conversation_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        bail!("invalid conversation id");
    }
    Ok(())
}

/// `<project root>/.keystave/agent-sessions/<percent-encoded branch id>/`
pub fn branch_dir(project_root: &Path, branch_id: &str) -> Result<PathBuf> {
    Ok(project_root
        .join(SESSIONS_DIR)
        .join(encode_branch(branch_id)?))
}

/// `<branch dir>/<conversation id>.jsonl`
pub fn conversation_file(
    project_root: &Path,
    branch_id: &str,
    conversation_id: &str,
) -> Result<PathBuf> {
    check_conversation_id(conversation_id)?;
    Ok(branch_dir(project_root, branch_id)?.join(format!("{conversation_id}.jsonl")))
}

/// Moves a pre-conversation `<branch>.jsonl` into the branch folder as its `default` conversation.
fn migrate_single_transcript(project_root: &Path, branch_id: &str) -> Result<()> {
    let legacy = project_root
        .join(SESSIONS_DIR)
        .join(format!("{}.jsonl", encode_branch(branch_id)?));
    if !legacy.is_file() {
        return Ok(());
    }
    let target = conversation_file(project_root, branch_id, DEFAULT_CONVERSATION)?;
    if target.exists() {
        return Ok(());
    }
    fs::create_dir_all(target.parent().context("conversation file has a folder")?)?;
    fs::rename(&legacy, &target)
        .with_context(|| format!("moving {} into {}", legacy.display(), target.display()))
}

/// The branch's conversations, most recently written first.
pub fn list(project_root: &Path, branch_id: &str) -> Result<Vec<ConversationSummary>> {
    migrate_single_transcript(project_root, branch_id)?;
    let dir = branch_dir(project_root, branch_id)?;
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", dir.display())),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if check_conversation_id(id).is_err() {
            continue;
        }
        let updated_at_ms = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        out.push(ConversationSummary {
            id: id.to_string(),
            title: read_title(&path).unwrap_or_default(),
            updated_at_ms,
        });
    }
    out.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(out)
}

/// The stored title, else the text of the first question within the first few lines.
fn read_title(path: &Path) -> Result<String> {
    let reader = BufReader::new(fs::File::open(path)?);
    for line in reader.lines().take(TITLE_SCAN_LINES) {
        let Ok(value) = serde_json::from_str::<Value>(&line?) else {
            continue;
        };
        if let Some(title) = stored_title(&value) {
            return Ok(title);
        }
        if value.get("role").and_then(Value::as_str) == Some("user") {
            return Ok(clean_title(&message_text(&value)));
        }
    }
    Ok(String::new())
}

fn stored_title(value: &Value) -> Option<String> {
    value
        .get("conversation")?
        .get("title")?
        .as_str()
        .map(clean_title)
        .filter(|t| !t.is_empty())
}

fn message_text(message: &Value) -> String {
    match message.get("content") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// One line of at most `MAX_TITLE_CHARS` characters.
fn clean_title(raw: &str) -> String {
    let flat = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= MAX_TITLE_CHARS {
        return flat;
    }
    let mut cut: String = flat.chars().take(MAX_TITLE_CHARS - 1).collect();
    cut.push('…');
    cut
}

/// A conversation's saved transcript; empty when none was saved. Unreadable lines are skipped.
pub fn load(project_root: &Path, branch_id: &str, conversation_id: &str) -> Result<Vec<Value>> {
    migrate_single_transcript(project_root, branch_id)?;
    let path = conversation_file(project_root, branch_id, conversation_id)?;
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

/// Replaces a conversation's transcript; an empty one removes the conversation. `title` replaces
/// the stored title; `None` keeps the one already stored.
pub fn save(
    project_root: &Path,
    branch_id: &str,
    conversation_id: &str,
    title: Option<&str>,
    messages: &[Value],
) -> Result<()> {
    migrate_single_transcript(project_root, branch_id)?;
    let path = conversation_file(project_root, branch_id, conversation_id)?;
    if messages.is_empty() {
        return delete(project_root, branch_id, conversation_id);
    }
    if !messages.iter().all(is_message) {
        bail!("every transcript entry must be an object with a string `role`");
    }
    let title = match title {
        Some(t) => clean_title(t),
        None => read_stored_title(&path),
    };
    let mut body = String::new();
    if !title.is_empty() {
        body.push_str(&serde_json::to_string(
            &json!({ "conversation": { "title": title } }),
        )?);
        body.push('\n');
    }
    for message in messages {
        body.push_str(&serde_json::to_string(message)?);
        body.push('\n');
    }
    if body.len() > MAX_SESSION_BYTES {
        bail!("transcript is larger than {MAX_SESSION_BYTES} bytes");
    }

    let dir = path.parent().context("conversation file has a folder")?;
    fs::create_dir_all(dir)?;
    let sessions = project_root.join(SESSIONS_DIR);
    let ignore = sessions.join(".gitignore");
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

/// The title on a conversation file's meta line; empty when there is none.
fn read_stored_title(path: &Path) -> String {
    let Ok(file) = fs::File::open(path) else {
        return String::new();
    };
    let mut first = String::new();
    if BufReader::new(file).read_line(&mut first).is_err() {
        return String::new();
    }
    serde_json::from_str::<Value>(first.trim_end())
        .ok()
        .and_then(|v| stored_title(&v))
        .unwrap_or_default()
}

/// Removes a conversation (a missing one is not an error), and the branch folder once empty.
pub fn delete(project_root: &Path, branch_id: &str, conversation_id: &str) -> Result<()> {
    migrate_single_transcript(project_root, branch_id)?;
    let path = conversation_file(project_root, branch_id, conversation_id)?;
    match fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    if let Some(dir) = path.parent() {
        // Fails while other conversations remain, which is the point.
        let _ = fs::remove_dir(dir);
    }
    Ok(())
}

fn is_message(value: &Value) -> bool {
    value.get("role").is_some_and(Value::is_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user(text: &str) -> Value {
        json!({ "role": "user", "content": text, "timestamp": 1 })
    }

    #[test]
    fn branch_and_conversation_ids_become_flat_names() {
        let root = Path::new("/vault/p");
        assert_eq!(
            conversation_file(root, "main", "default").unwrap(),
            root.join(".keystave/agent-sessions/main/default.jsonl")
        );
        assert_eq!(
            conversation_file(root, "what-if/escrow_v2", "c-1").unwrap(),
            root.join(".keystave/agent-sessions/what-if%2Fescrow_v2/c-1.jsonl")
        );
        let traversal = branch_dir(root, "../../etc/passwd").unwrap();
        assert_eq!(traversal.parent().unwrap(), root.join(SESSIONS_DIR));
        assert!(branch_dir(root, "").is_err());
        assert!(branch_dir(root, &"x".repeat(201)).is_err());
        for bad in ["", "../x", "a/b", "a.b", &"c".repeat(65)] {
            assert!(
                conversation_file(root, "main", bad).is_err(),
                "{bad:?} refused"
            );
        }
    }

    #[test]
    fn conversations_round_trip_separately_and_ignore_themselves() {
        let tmp = tempfile::tempdir().expect("tempdir");
        assert!(load(tmp.path(), "main", "default").unwrap().is_empty());
        assert!(list(tmp.path(), "main").unwrap().is_empty());

        let first = vec![
            user("这个决定还成立吗？"),
            json!({ "role": "assistant", "content": [{ "type": "text", "text": "**成立**" }] }),
        ];
        let second = vec![user("提炼来源随写")];
        save(tmp.path(), "what-if/escrow", "default", None, &first).unwrap();
        save(tmp.path(), "what-if/escrow", "c-2", None, &second).unwrap();
        assert_eq!(
            load(tmp.path(), "what-if/escrow", "default").unwrap(),
            first
        );
        assert_eq!(load(tmp.path(), "what-if/escrow", "c-2").unwrap(), second);
        assert!(
            list(tmp.path(), "main").unwrap().is_empty(),
            "branches are separate"
        );

        let ignore = fs::read_to_string(tmp.path().join(SESSIONS_DIR).join(".gitignore")).unwrap();
        assert!(ignore.lines().any(|l| l == "*"));
        let dir = branch_dir(tmp.path(), "what-if/escrow").unwrap();
        assert!(!dir.join("c-2.jsonl.tmp").exists());

        save(tmp.path(), "what-if/escrow", "c-2", None, &[]).unwrap();
        assert!(load(tmp.path(), "what-if/escrow", "c-2")
            .unwrap()
            .is_empty());
        let ids: Vec<_> = list(tmp.path(), "what-if/escrow")
            .unwrap()
            .into_iter()
            .map(|c| c.id)
            .collect();
        assert_eq!(ids, ["default"]);
        delete(tmp.path(), "what-if/escrow", "default").unwrap();
        delete(tmp.path(), "what-if/escrow", "default").unwrap();
        assert!(!dir.exists(), "an empty branch folder goes too");
    }

    #[test]
    fn titles_are_stored_kept_and_fall_back_to_the_first_question() {
        let tmp = tempfile::tempdir().expect("tempdir");
        save(
            tmp.path(),
            "main",
            "c-a",
            Some("提炼 · due-diligence.md#L1"),
            &[user("长长的提炼指令")],
        )
        .unwrap();
        save(tmp.path(), "main", "c-b", None, &[user("  第一个\n问题  ")]).unwrap();

        // A later save without a title keeps the stored one; the meta line is never a message.
        save(
            tmp.path(),
            "main",
            "c-a",
            None,
            &[user("长长的提炼指令"), user("追问")],
        )
        .unwrap();
        assert_eq!(load(tmp.path(), "main", "c-a").unwrap().len(), 2);

        let titles: std::collections::HashMap<_, _> = list(tmp.path(), "main")
            .unwrap()
            .into_iter()
            .map(|c| (c.id, c.title))
            .collect();
        assert_eq!(titles["c-a"], "提炼 · due-diligence.md#L1");
        assert_eq!(titles["c-b"], "第一个 问题");

        let long = "很".repeat(300);
        save(tmp.path(), "main", "c-c", Some(&long), &[user("q")]).unwrap();
        let listed = list(tmp.path(), "main").unwrap();
        let title = &listed.iter().find(|c| c.id == "c-c").unwrap().title;
        assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
        assert!(title.ends_with('…'));
    }

    #[test]
    fn a_single_branch_transcript_becomes_the_default_conversation() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let sessions = tmp.path().join(SESSIONS_DIR);
        fs::create_dir_all(&sessions).unwrap();
        fs::write(
            sessions.join("main.jsonl"),
            "{\"role\":\"user\",\"content\":\"旧的对话\"}\n",
        )
        .unwrap();

        let listed = list(tmp.path(), "main").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, DEFAULT_CONVERSATION);
        assert_eq!(listed[0].title, "旧的对话");
        assert!(!sessions.join("main.jsonl").exists(), "moved, not copied");
        assert_eq!(
            load(tmp.path(), "main", DEFAULT_CONVERSATION).unwrap(),
            vec![json!({ "role": "user", "content": "旧的对话" })]
        );
    }

    #[test]
    fn malformed_entries_are_refused_or_skipped() {
        let tmp = tempfile::tempdir().expect("tempdir");
        assert!(save(
            tmp.path(),
            "main",
            "default",
            None,
            &[json!({ "content": "no role" })]
        )
        .is_err());
        assert!(save(tmp.path(), "main", "default", None, &[json!("text")]).is_err());

        let file = conversation_file(tmp.path(), "main", "default").unwrap();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            "{\"role\":\"user\",\"content\":\"ok\"}\nnot json\n{\"x\":1}\n",
        )
        .unwrap();
        assert_eq!(
            load(tmp.path(), "main", "default").unwrap(),
            vec![json!({ "role": "user", "content": "ok" })]
        );
    }

    #[test]
    fn oversized_transcripts_are_refused() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let huge = json!({ "role": "user", "content": "x".repeat(MAX_SESSION_BYTES) });
        assert!(save(tmp.path(), "main", "default", None, &[huge]).is_err());
        assert!(!conversation_file(tmp.path(), "main", "default")
            .unwrap()
            .exists());
    }
}
