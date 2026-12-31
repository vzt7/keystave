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

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use keystave_core::SESSION_VERSION;
use serde::Serialize;
use serde_json::{json, Value};

pub const SESSIONS_DIR: &str = ".keystave/agent-sessions";
/// The conversation a branch starts with.
pub const DEFAULT_CONVERSATION: &str = "default";
/// A saved transcript is capped; the webview trims older turns before it gets near this.
pub const MAX_SESSION_BYTES: usize = 8 * 1024 * 1024;
const MAX_BRANCH_ID_CHARS: usize = 200;
const MAX_CONVERSATION_ID_CHARS: usize = 64;
const MAX_TITLE_CHARS: usize = 120;
/// How many lines a listing reads looking for the first question of an untitled conversation.
const TITLE_SCAN_LINES: usize = 8;

// Each desktop process has one webview. Remember exactly what it read or
// committed, including absence, without retaining a second copy of the chat.
static SESSIONS: LazyLock<Sessions> = LazyLock::new(Sessions::default);

#[derive(Default)]
struct Sessions {
    seen: Mutex<HashMap<PathBuf, Revision>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Revision {
    Missing,
    Present(blake3::Hash),
    Listed(MenuStamp),
    Unreadable,
}

/// Listing only reads a few lines. Use the same open file for its title and
/// identity so an atomic replacement cannot lend a new identity to an old title.
#[derive(Clone, Copy, PartialEq, Eq)]
struct MenuStamp {
    size: u64,
    modified: SystemTime,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
    #[cfg(not(unix))]
    created: Option<SystemTime>,
}

impl MenuStamp {
    fn read(file: &fs::File) -> Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok(Self {
            size: meta.len(),
            modified: meta.modified()?,
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
            #[cfg(not(unix))]
            created: meta.created().ok(),
        })
    }
}

enum Change<'a> {
    Save(Option<&'a str>, &'a [Value]),
    Delete,
}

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

/// The branch's conversations, most recently written first.
pub fn list(project_root: &Path, branch_id: &str) -> Result<Vec<ConversationSummary>> {
    SESSIONS.list(project_root, branch_id)
}

impl Sessions {
    fn list(&self, project_root: &Path, branch_id: &str) -> Result<Vec<ConversationSummary>> {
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
            let (title, updated_at_ms, revision) = match read_listing(&path) {
                Ok((stamp, title)) => {
                    let time = stamp
                        .modified
                        .duration_since(UNIX_EPOCH)
                        .map_or(0, |d| d.as_millis() as u64);
                    (title, time, Revision::Listed(stamp))
                }
                Err(_) => (String::new(), 0, Revision::Unreadable),
            };
            out.push(ConversationSummary {
                id: id.to_string(),
                title,
                updated_at_ms,
            });
            // Menu refreshes cannot authorize an older menu's pending delete,
            // or replace a full digest already pinned by a load or save.
            self.seen
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry(path)
                .or_insert(revision);
        }
        out.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }
}

/// The stored title, else the text of the first question within the first few lines.
fn read_listing(path: &Path) -> Result<(MenuStamp, String)> {
    let file = fs::File::open(path)?;
    let stamp = MenuStamp::read(&file)?;
    if stamp.size > MAX_SESSION_BYTES as u64 {
        bail!("transcript is larger than {MAX_SESSION_BYTES} bytes");
    }
    let reader = BufReader::new(file.take(MAX_SESSION_BYTES as u64));
    for line in reader.lines().take(TITLE_SCAN_LINES) {
        let Ok(value) = serde_json::from_str::<Value>(&line?) else {
            continue;
        };
        if let Some(title) = stored_title(&value) {
            return Ok((stamp, title));
        }
        if value.get("role").and_then(Value::as_str) == Some("user") {
            return Ok((stamp, clean_title(&message_text(&value))));
        }
    }
    Ok((stamp, String::new()))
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

/// Only a missing file is an empty session. Never turn a recovery candidate into
/// an apparently complete transcript that the next turn could overwrite.
pub fn load(project_root: &Path, branch_id: &str, conversation_id: &str) -> Result<Vec<Value>> {
    SESSIONS.load(conversation_file(project_root, branch_id, conversation_id)?)
}

impl Sessions {
    fn load(&self, path: PathBuf) -> Result<Vec<Value>> {
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        let read = read_bytes(&path, false);
        // Record even a malformed transcript so an explicit deletion remains
        // possible, but only while it is still the same file.
        let revision = read.as_ref().map_or(Revision::Unreadable, |(_, rev)| *rev);
        seen.insert(path.clone(), revision);
        drop(seen);
        Ok(parse_transcript(&path, read?.0.as_deref())?.1)
    }

    fn change(&self, root: &Path, path: PathBuf, change: Change<'_>) -> Result<()> {
        keystave_core::Vault::ensure_project_format_writable(root)?;
        let dir = root.join(".keystave");
        fs::create_dir_all(&dir)?;
        // Lock a stable sibling. Atomic replacement changes the transcript inode.
        let lock = fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("agent-sessions.lock"))?;
        lock.lock()?;
        keystave_core::Vault::ensure_project_format_writable(root)?;
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        // Unseen names can only create new files. A menu observation supports
        // an explicit delete, never a replacement or a reset.
        let expected = seen.get(&path).copied().unwrap_or(Revision::Missing);
        let listed = matches!((&change, expected), (Change::Delete, Revision::Listed(_)));
        let (bytes, current) = read_bytes(&path, listed)?;
        if current != expected {
            bail!("Conversation changed in another window. Reopen the app to load the latest history.");
        }
        let next = match change {
            Change::Save(title, messages) => {
                // An empty save is a reset. It still requires a complete transcript.
                let (header, _) = parse_transcript(&path, bytes.as_deref())?;
                if messages.is_empty() {
                    remove_file(&path)?;
                    Revision::Missing
                } else {
                    write_transcript(root, &path, header, title, messages)?
                }
            }
            Change::Delete => {
                remove_file(&path)?;
                Revision::Missing
            }
        };
        seen.insert(path, next);
        Ok(())
    }
}

fn read_bytes(path: &Path, listed: bool) -> Result<(Option<Vec<u8>>, Revision)> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((None, Revision::Missing)),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let stamp = listed.then(|| MenuStamp::read(&file)).transpose()?;
    let mut bytes = Vec::new();
    file.take(MAX_SESSION_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .with_context(|| format!("reading {}", path.display()))?;
    if bytes.len() > MAX_SESSION_BYTES {
        bail!("transcript is larger than {MAX_SESSION_BYTES} bytes");
    }
    let revision = match stamp {
        Some(stamp) => Revision::Listed(stamp),
        None => Revision::Present(blake3::hash(&bytes)),
    };
    Ok((Some(bytes), revision))
}

fn parse_transcript(path: &Path, bytes: Option<&[u8]>) -> Result<(Option<Value>, Vec<Value>)> {
    let Some(bytes) = bytes else {
        return Ok(Default::default());
    };
    let text = std::str::from_utf8(bytes).with_context(|| format!("reading {}", path.display()))?;
    let mut header = None;
    let mut messages = Vec::new();
    for (i, line) in text.lines().enumerate() {
        let invalid = || format!("invalid transcript in {} at line {}", path.display(), i + 1);
        let value: Value = serde_json::from_str(line).with_context(invalid)?;
        if is_message(&value) {
            messages.push(value);
        } else if i == 0 && value.get("role").is_none() {
            let meta = value
                .get("conversation")
                .and_then(Value::as_object)
                .with_context(invalid)?;
            if meta.get("title").is_some_and(|title| !title.is_string()) {
                bail!(invalid());
            }
            // Unversioned transcripts predate the metadata version. Preserve
            // compatible extension fields both inside and outside conversation.
            for version in [meta.get("version"), value.get("version")]
                .into_iter()
                .flatten()
            {
                if version
                    .as_u64()
                    .is_none_or(|v| v > u64::from(SESSION_VERSION))
                {
                    bail!("unsupported conversation version in {}", path.display());
                }
            }
            header = Some(value);
        } else {
            bail!(invalid());
        }
    }
    if messages.is_empty() {
        bail!("incomplete transcript in {}", path.display());
    }
    Ok((header, messages))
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
    SESSIONS.change(
        project_root,
        conversation_file(project_root, branch_id, conversation_id)?,
        Change::Save(title, messages),
    )
}

fn write_transcript(
    project_root: &Path,
    path: &Path,
    mut header: Option<Value>,
    title: Option<&str>,
    messages: &[Value],
) -> Result<Revision> {
    if !messages.iter().all(is_message) {
        bail!("every transcript entry must be a message with a role and content");
    }
    if let Some(title) = title {
        let meta =
            header.get_or_insert_with(|| json!({ "conversation": { "version": SESSION_VERSION } }));
        meta["conversation"]["title"] = Value::String(clean_title(title));
    }
    let mut body = String::new();
    if let Some(metadata) = header {
        body.push_str(&serde_json::to_string(&metadata)?);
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
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(body.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(Revision::Present(blake3::hash(body.as_bytes())))
}

/// Removes a conversation (a missing one is not an error), and the branch folder once empty.
pub fn delete(project_root: &Path, branch_id: &str, conversation_id: &str) -> Result<()> {
    SESSIONS.change(
        project_root,
        conversation_file(project_root, branch_id, conversation_id)?,
        Change::Delete,
    )
}

fn remove_file(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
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
    matches!(
        value.get("role").and_then(Value::as_str),
        Some("user" | "assistant" | "toolResult" | "system")
    ) && match value.get("content") {
        Some(Value::String(_)) => true,
        // The relay reads fields on every block. Reject nulls and primitives
        // without excluding empty aborted replies or provider-specific fields.
        Some(Value::Array(blocks)) => blocks.iter().all(Value::is_object),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user(text: &str) -> Value {
        json!({ "role": "user", "content": text, "timestamp": 1 })
    }

    #[test]
    fn another_instances_save_or_delete_invalidates_stale_writes() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = conversation_file(root, "main", "default").unwrap();
        let a = Sessions::default();
        let b = Sessions::default();
        let first = [user("first")];
        let latest = [user("first"), user("second")];
        a.change(root, path.clone(), Change::Save(None, &first))
            .unwrap();
        assert_eq!(a.load(path.clone()).unwrap(), first);
        assert_eq!(b.load(path.clone()).unwrap(), first);
        b.change(root, path.clone(), Change::Save(None, &latest))
            .unwrap();
        let saved = fs::read(&path).unwrap();
        for stale in [
            Change::Save(None, &first),
            Change::Save(None, &[]),
            Change::Delete,
        ] {
            let err = a.change(root, path.clone(), stale).unwrap_err();
            assert!(err.to_string().contains("changed in another window"));
            assert_eq!(fs::read(&path).unwrap(), saved);
        }
        assert_eq!(a.load(path.clone()).unwrap(), latest);
        b.change(root, path.clone(), Change::Delete).unwrap();
        assert!(a
            .change(root, path.clone(), Change::Save(None, &latest))
            .is_err());
        assert!(!path.exists());
    }

    #[test]
    fn deleting_from_a_menu_requires_the_first_observed_file() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = conversation_file(root, "main", "c").unwrap();
        let menu = Sessions::default();
        let writer = Sessions::default();
        let first = [user("first")];
        let latest = [user("first"), user("second")];
        writer
            .change(root, path.clone(), Change::Save(None, &first))
            .unwrap();
        assert!(Sessions::default()
            .change(root, path.clone(), Change::Delete)
            .is_err());
        assert_eq!(menu.list(root, "main").unwrap()[0].title, "first");
        assert!(menu
            .change(root, path.clone(), Change::Save(None, &[]))
            .is_err());
        writer
            .change(root, path.clone(), Change::Save(None, &latest))
            .unwrap();
        let saved = fs::read(&path).unwrap();
        for _ in 0..2 {
            assert!(menu.change(root, path.clone(), Change::Delete).is_err());
            assert_eq!(fs::read(&path).unwrap(), saved);
            // A passive menu refresh must not replace the original observation.
            menu.list(root, "main").unwrap();
        }
        let fresh = Sessions::default();
        fresh.list(root, "main").unwrap();
        fresh.change(root, path.clone(), Change::Delete).unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn listing_never_replaces_a_loaded_digest() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = conversation_file(root, "main", "c").unwrap();
        let reader = Sessions::default();
        let writer = Sessions::default();
        writer
            .change(root, path.clone(), Change::Save(None, &[user("one")]))
            .unwrap();
        reader.list(root, "main").unwrap();
        reader.load(path.clone()).unwrap();
        writer
            .change(root, path.clone(), Change::Save(None, &[user("two")]))
            .unwrap();
        assert_eq!(reader.list(root, "main").unwrap()[0].title, "two");
        assert!(reader.change(root, path.clone(), Change::Delete).is_err());
        assert_eq!(reader.load(path).unwrap(), [user("two")]);
    }

    #[test]
    fn incomplete_reads_never_authorize_deletion_of_an_oversized_or_replaced_file() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = conversation_file(root, "main", "c").unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let sessions = Sessions::default();
        let limit = MAX_SESSION_BYTES as u64;
        fs::File::create(&path).unwrap().set_len(limit + 1).unwrap();
        sessions.list(root, "main").unwrap();
        assert!(sessions.change(root, path.clone(), Change::Delete).is_err());
        assert!(sessions.load(path.clone()).is_err());
        fs::File::create(&path).unwrap().set_len(limit + 2).unwrap();
        assert!(sessions.change(root, path.clone(), Change::Delete).is_err());
        assert_eq!(fs::metadata(&path).unwrap().len(), limit + 2);
        fs::write(&path, user("recovered").to_string()).unwrap();
        sessions.list(root, "main").unwrap();
        assert!(sessions.change(root, path.clone(), Change::Delete).is_err());
        assert_eq!(sessions.load(path.clone()).unwrap(), [user("recovered")]);
        sessions.change(root, path, Change::Delete).unwrap();
    }

    #[test]
    fn simultaneous_first_saves_have_one_winner_and_reads_create_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = conversation_file(root, "main", "default").unwrap();
        let a = Sessions::default();
        let b = Sessions::default();
        assert!(a.load(path.clone()).unwrap().is_empty());
        assert!(b.load(path.clone()).unwrap().is_empty());
        assert!(!root.join(".keystave").exists());
        let start = std::sync::Barrier::new(2);
        let write = |sessions: &Sessions, who: &str| {
            start.wait();
            sessions.change(root, path.clone(), Change::Save(None, &[user(who)]))
        };
        let (one, two) = std::thread::scope(|scope| {
            let one = scope.spawn(|| write(&a, "one"));
            let two = write(&b, "two");
            (one.join().unwrap(), two)
        });
        assert_ne!(one.is_ok(), two.is_ok());
        let winner = if one.is_ok() { "one" } else { "two" };
        assert!(Sessions::default()
            .change(root, path.clone(), Change::Save(None, &[user("collision")]))
            .is_err());
        assert_eq!(a.load(path).unwrap(), [user(winner)]);
    }

    #[test]
    fn failed_read_permits_explicit_deletion_only_of_the_observed_damaged_file() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = conversation_file(root, "main", "default").unwrap();
        let sessions = Sessions::default();
        sessions
            .change(root, path.clone(), Change::Save(None, &[user("first")]))
            .unwrap();
        fs::write(&path, b"{").unwrap();
        assert!(sessions.load(path.clone()).is_err());
        assert!(sessions
            .change(root, path.clone(), Change::Save(None, &[]))
            .is_err());
        fs::write(&path, b"{\"role\":").unwrap();
        assert!(sessions.change(root, path.clone(), Change::Delete).is_err());
        assert!(sessions.load(path.clone()).is_err());
        sessions.change(root, path.clone(), Change::Delete).unwrap();
        assert!(!path.exists());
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
    fn malformed_or_partial_transcripts_cannot_be_replaced_or_reset() {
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
        let valid = user("previous").to_string();
        for bytes in [
            format!("{valid}\nnot json\n{valid}\n").into_bytes(),
            format!("{valid}\n{{\"role\":\"assistant\"").into_bytes(),
            format!("{valid}\n{{\"x\":1}}\n").into_bytes(),
            format!("{valid}\n{{\"role\":\"user\"}}\n").into_bytes(),
            format!("{valid}\n{{\"conversation\":{{\"title\":\"later\"}}}}\n").into_bytes(),
            b"{\"conversation\":{\"title\":\"only\"}}\n".to_vec(),
            vec![],
            vec![0xff],
        ] {
            fs::write(&file, &bytes).unwrap();
            assert!(load(tmp.path(), "main", "default").is_err());
            assert!(save(tmp.path(), "main", "default", None, &[user("new")]).is_err());
            assert!(save(tmp.path(), "main", "default", Some("new"), &[]).is_err());
            assert_eq!(fs::read(&file).unwrap(), bytes);
        }
        fs::write(&file, &valid).unwrap();
        assert_eq!(
            load(tmp.path(), "main", "default").unwrap(),
            [user("previous")]
        );
        save(tmp.path(), "main", "default", None, &[user("new")]).unwrap();
        assert_eq!(load(tmp.path(), "main", "default").unwrap(), [user("new")]);
    }

    #[test]
    fn invalid_content_blocks_cannot_be_loaded_saved_or_reset() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        let file = conversation_file(root, "main", "default").unwrap();
        let compatible = [
            user("previous"),
            json!({"role":"assistant","content":"legacy reply"}),
            json!({"role":"assistant","content":[],"stopReason":"aborted"}),
            json!({"role":"toolResult","content":[{"type":"text","text":"ok","extra":null}]}),
        ];
        save(root, "main", "default", None, &compatible).unwrap();
        assert_eq!(load(root, "main", "default").unwrap(), compatible);
        let original = fs::read_to_string(&file).unwrap();
        for role in ["user", "assistant", "toolResult"] {
            for invalid in [Value::Null, json!(42), json!("fragment")] {
                let message = json!({"role":role,"content":[{"type":"text","text":"ok"},invalid]});
                assert!(save(
                    root,
                    "main",
                    "default",
                    None,
                    std::slice::from_ref(&message)
                )
                .is_err());
                assert_eq!(fs::read_to_string(&file).unwrap(), original);
                let broken = format!("{original}{message}\n");
                fs::write(&file, &broken).unwrap();
                assert!(load(root, "main", "default").is_err());
                assert!(save(root, "main", "default", None, &[user("new")]).is_err());
                assert!(save(root, "main", "default", None, &[]).is_err());
                assert_eq!(fs::read_to_string(&file).unwrap(), broken);
                fs::write(&file, &original).unwrap();
            }
        }
    }

    #[test]
    fn compatible_metadata_survives_title_updates_and_newer_versions_are_never_rewritten() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        let file = conversation_file(root, "main", "default").unwrap();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let message = user("first");
        for mut header in [
            json!({"conversation":{"title":"old"}}),
            json!({"conversation":{"version":SESSION_VERSION,"title":"old","extra":[1,2]},"extension":{"x":1}}),
        ] {
            fs::write(&file, format!("{header}\n{message}\n")).unwrap();
            let loaded = load(root, "main", "default").unwrap();
            for title in [None, Some("new")] {
                save(root, "main", "default", title, &loaded).unwrap();
                if let Some(title) = title {
                    header["conversation"]["title"] = json!(title);
                }
                let body = fs::read_to_string(&file).unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(body.lines().next().unwrap()).unwrap(),
                    header
                );
            }
        }
        for header in [
            json!({"conversation":{"title":"future","version":SESSION_VERSION + 1}}),
            json!({"conversation":{"title":"future"},"version":SESSION_VERSION + 1}),
            json!({"conversation":{"title":"future","version":"unknown"}}),
        ] {
            let bytes = format!("{header}\n{message}\n");
            fs::write(&file, &bytes).unwrap();
            assert!(load(root, "main", "default").is_err());
            assert!(save(root, "main", "default", None, &[user("new")]).is_err());
            assert!(save(root, "main", "default", None, &[]).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), bytes);
        }
    }

    #[test]
    fn newer_project_allows_transcript_reads_but_no_replace_reset_or_delete() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path();
        let original = user("preserve");
        save(
            root,
            "main",
            "default",
            None,
            std::slice::from_ref(&original),
        )
        .unwrap();
        fs::write(
            root.join(".keystave/project.json"),
            r#"{"keystave":{"format":999}}"#,
        )
        .unwrap();
        assert!(save(root, "main", "default", None, &[user("new")]).is_err());
        assert!(save(root, "main", "default", None, &[]).is_err());
        assert!(delete(root, "main", "default").is_err());
        assert_eq!(list(root, "main").unwrap().len(), 1);
        assert_eq!(load(root, "main", "default").unwrap(), [original]);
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
