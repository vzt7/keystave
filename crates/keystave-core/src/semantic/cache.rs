//! Keep a pending embedding job bound to the same project directory and
//! cache file across provider calls, lock waits and the final stale-row prune.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};

use crate::error::{KeystaveError, Result};
use crate::vault::Vault;

// Opening and closing a second descriptor for a SQLite file can drop the
// process's POSIX locks. Use stat alone on Unix, and volume/file IDs on Windows.
#[cfg(unix)]
type FileId = (u64, u64);
#[cfg(unix)]
fn identity(path: &Path) -> io::Result<FileId> {
    use std::os::unix::fs::MetadataExt;
    let meta = path.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
type FileId = same_file::Handle;
#[cfg(not(unix))]
fn identity(path: &Path) -> io::Result<FileId> {
    FileId::from_path(path)
}

pub(super) struct CacheTarget {
    root: PathBuf,
    path: PathBuf,
    directory: FileId,
    file: Option<FileId>,
}

impl CacheTarget {
    pub(super) fn capture(root: &Path, name: &str) -> Result<Self> {
        let dir = root.join(".keystave");
        let directory = identity(&dir)?;
        let path = dir.join(name);
        let file = match identity(&path) {
            Ok(id) => Some(id),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            root: root.to_owned(),
            path,
            directory,
            file,
        })
    }

    fn verify(&self) -> Result<()> {
        if identity(&self.root.join(".keystave"))? != self.directory
            || (self.file.is_some() && Some(identity(&self.path)?) != self.file)
        {
            return Err(KeystaveError::InvalidInput(
                "Project directory or vector cache changed during indexing".into(),
            ));
        }
        Vault::ensure_project_format_writable(&self.root)
    }

    pub(super) fn open(mut self, flags: OpenFlags, schema: i32, ddl: &str) -> Result<CacheDb> {
        self.verify()?;
        let mut conn = Connection::open_with_flags(&self.path, flags)?;
        if self.file.is_none() {
            self.file = Some(identity(&self.path)?);
        }
        self.verify()?;
        conn.busy_timeout(Duration::from_secs(5))?;
        let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > schema {
            return Err(KeystaveError::InvalidInput(format!(
                "Vector cache uses newer schema version {version} (max supported {schema})"
            )));
        }
        initialize_cache(&mut conn, &self, schema, ddl)?;
        Ok(CacheDb {
            conn,
            target: Some(self),
        })
    }
}

pub(super) struct CacheDb {
    pub(super) conn: Connection,
    target: Option<CacheTarget>,
}

impl CacheDb {
    pub(super) fn read_only(path: &Path, schema: i32) -> Result<Option<Self>> {
        if !path.is_file() {
            return Ok(None);
        }
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")?;
        let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        Ok((version == schema).then_some(Self { conn, target: None }))
    }

    pub(super) fn begin_write(&mut self, schema: i32) -> Result<Transaction<'_>> {
        let target = self
            .target
            .as_ref()
            .ok_or_else(|| KeystaveError::InvalidInput("Vector cache is read-only".into()))?;
        let (tx, version) = lock_cache(&mut self.conn, target)?;
        if version != schema {
            return Err(KeystaveError::InvalidInput(
                "Vector cache schema changed during indexing".into(),
            ));
        }
        Ok(tx)
    }
}

/// Provider calls and waits for the cache lock can outlive an upgrade.
/// Recheck after taking the lock, even without a desktop cancellation signal.
fn lock_cache<'a>(db: &'a mut Connection, target: &CacheTarget) -> Result<(Transaction<'a>, i32)> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    target.verify()?;
    let version: i32 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    Ok((tx, version))
}

/// The initial version check protects journal setup. A WAL reader can still
/// see the old version while a different connection is upgrading the cache.
fn initialize_cache(
    db: &mut Connection,
    target: &CacheTarget,
    schema: i32,
    ddl: &str,
) -> Result<()> {
    db.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")?;
    let (tx, version) = lock_cache(db, target)?;
    if version > schema {
        return Err(KeystaveError::InvalidInput(
            "Vector cache uses a newer schema version".into(),
        ));
    }
    tx.execute_batch(ddl)?;
    if version < schema {
        tx.pragma_update(None, "user_version", schema)?;
    }
    tx.commit()?;
    Ok(())
}

#[test]
fn cache_initialization_does_not_overwrite_a_concurrent_wal_upgrade() {
    let temp = tempfile::tempdir().unwrap();
    std::fs::create_dir(temp.path().join(".keystave")).unwrap();
    let path = temp.path().join(".keystave/vectors.sqlite");
    let upgraded = Connection::open(&path).unwrap();
    upgraded
        .execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA user_version=1;
             BEGIN IMMEDIATE; PRAGMA user_version=99;",
        )
        .unwrap();
    let mut old = Connection::open(&path).unwrap();
    let version = |db: &Connection| {
        db.query_row("PRAGMA user_version", [], |row| row.get::<_, i32>(0))
            .unwrap()
    };
    assert_eq!(version(&old), 1);
    upgraded.execute_batch("COMMIT").unwrap();
    let target = CacheTarget::capture(temp.path(), "vectors.sqlite").unwrap();
    let result = initialize_cache(&mut old, &target, 1, "CREATE TABLE old_cache(id TEXT)");
    assert!(result.is_err());
    assert_eq!(version(&upgraded), 99);
    let created: bool = upgraded
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='old_cache')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!created);
}
