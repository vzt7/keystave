//! Immutable before-images for the growing organizer case. Every root stands
//! alone, so even the oldest edit needs no replay or access to current Markdown.

use std::collections::{hash_map::Entry, HashMap};

use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use rusqlite::{params, Connection};

use crate::error::{KeystaveError, Result};

const VERSION: u8 = 1;
const FANOUT: usize = 16;
const MAX_LEAF: usize = 4096;
const NODES_PER_LEAF: usize = 4;
type Digest = [u8; 32];

fn damaged() -> KeystaveError {
    KeystaveError::InvalidInput("Invalid mutation snapshot. No files restored.".into())
}

// Bind the position as well as the level. A malformed tree cannot expand a
// single block into arbitrarily many copies, or substitute an index for text.
fn digest(level: u8, position: usize, bytes: &[u8]) -> Digest {
    let mut hash = blake3::Hasher::new();
    hash.update(&[VERSION, level]);
    hash.update(&(position as u64).to_le_bytes());
    hash.update(bytes);
    *hash.finalize().as_bytes()
}

// Bind the exact root to its file. A valid root from another edit of this
// file must not pass as this entry's before-image. Older readers require an
// explicit previous_markdown field and refuse this undo.
pub(super) fn manifest(file_path: &str, root: &[u8]) -> String {
    // Keep keys sorted in both serde_json map configurations.
    serde_json::json!([{"blocks": VERSION, "rel_path": file_path,
        "snapshot_root": STANDARD_NO_PAD.encode(root)}])
    .to_string()
}

/// Called inside the file write transaction. Appending a point replaces the
/// last leaf and its path to the root. An edge insert leaves later groups of
/// nodes aligned. Splits are byte offsets, independent of Markdown validity.
pub(super) fn store(conn: &Connection, text: &str) -> Result<Vec<u8>> {
    let mut lookup = conn.prepare_cached("SELECT data=?2 FROM mutation_blocks WHERE digest=?1")?;
    let mut insert =
        conn.prepare_cached("INSERT INTO mutation_blocks(digest, data) VALUES (?1, ?2)")?;
    let mut store_block = |level, pos, data: &[u8]| -> Result<Digest> {
        let id = digest(level, pos, data);
        let mut rows = lookup.query(params![id, data])?;
        if let Some(existing) = rows.next()? {
            if !existing.get::<_, bool>(0)? {
                return Err(damaged());
            }
        } else if insert.execute(params![id, data])? != 1 {
            return Err(damaged());
        }
        Ok(id)
    };
    let mut ids = Vec::new();
    let mut start = 0;
    // Include all leading metadata in the first group. Oversize groups are
    // split again, then joined before decoding UTF-8.
    for end in text
        .match_indices("\n- [")
        .skip(NODES_PER_LEAF)
        .step_by(NODES_PER_LEAF)
        .map(|(at, _)| at + 1)
        .chain(std::iter::once(text.len()))
    {
        for data in text.as_bytes()[start..end].chunks(MAX_LEAF) {
            ids.push(store_block(0, ids.len(), data)?);
        }
        start = end;
    }
    let mut level = 0;
    while ids.len() > 1 {
        level += 1;
        ids = ids
            .chunks(FANOUT)
            .enumerate()
            .map(|(i, children)| store_block(level, i, children.as_flattened()))
            .collect::<Result<_>>()?;
    }
    let mut root = vec![VERSION, level];
    root.extend_from_slice(ids.first().ok_or_else(damaged)?);
    Ok(root)
}

/// Share verified pages only within one read of the recent history. Keeping
/// them across transactions would hide external modifications or a clear.
#[derive(Default)]
pub(super) struct Reader {
    pages: HashMap<(u8, usize, Digest), Vec<u8>>,
}

impl Reader {
    pub(super) fn read(
        &mut self,
        conn: &Connection,
        file_path: &str,
        files: &str,
        root: &[u8],
    ) -> Result<String> {
        if root.len() != 34 || files != manifest(file_path, root) {
            return Err(damaged());
        }
        let [VERSION, height, id @ ..] = root else {
            return Err(damaged());
        };
        // One hex digit of the block position per level.
        if u32::from(*height) > usize::BITS / FANOUT.ilog2() {
            return Err(damaged());
        }
        let id: Digest = id.try_into().map_err(|_| damaged())?;
        let mut stack = vec![(*height, 0usize, id)];
        let mut text = Vec::new();
        let mut stmt = conn.prepare_cached("SELECT data FROM mutation_blocks WHERE digest=?1")?;
        while let Some((level, pos, key)) = stack.pop() {
            let data = match self.pages.entry((level, pos, key)) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let data: Vec<u8> = stmt.query_row([key], |row| row.get(0))?;
                    if data.is_empty() || data.len() > MAX_LEAF || digest(level, pos, &data) != key
                    {
                        return Err(damaged());
                    }
                    entry.insert(data)
                }
            };
            if level == 0 {
                text.extend_from_slice(data);
            } else {
                let (children, tail) = data.as_chunks::<32>();
                if !tail.is_empty() || children.len() > FANOUT {
                    return Err(damaged());
                }
                let base = pos.checked_mul(FANOUT).ok_or_else(damaged)?;
                for (i, &child) in children.iter().enumerate().rev() {
                    stack.push((level - 1, base + i, child));
                }
            }
        }
        String::from_utf8(text).map_err(|_| damaged())
    }
}
