use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{KeystaveError, Result};
use crate::templates;

use super::{SourceTreeScan, Vault};

pub fn scan_source_tree(root: &Path) -> Result<SourceTreeScan> {
    source_tree(root, None)
}

fn source_tree(root: &Path, selected: Option<HashSet<PathBuf>>) -> Result<SourceTreeScan> {
    if !root.exists() {
        return Ok(SourceTreeScan::default());
    }
    let mut builder = ignore::WalkBuilder::new(root);
    builder
        .hidden(true)
        .parents(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .require_git(false)
        .follow_links(false)
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            if selected
                .as_ref()
                .is_some_and(|paths| !paths.contains(entry.path()))
            {
                return false;
            }
            let name = entry.file_name().to_string_lossy();
            !name.starts_with('.')
                && !(entry.file_type().is_some_and(|t| t.is_dir())
                    && matches!(name.as_ref(), "node_modules" | "target" | "dist"))
        });

    let mut files = Vec::new();
    let mut dirs = Vec::new();

    for item in builder.build() {
        let Ok(entry) = item else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        if rel
            .components()
            .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        {
            continue;
        }
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            continue;
        }
        let Some(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            dirs.push(rel_str);
        } else if ft.is_file() && Vault::is_supported_source_extension(entry.path()) {
            files.push(format!("sources/{rel_str}"));
        }
    }

    files.sort();
    files.dedup();
    dirs.sort();
    dirs.dedup();
    Ok(SourceTreeScan { files, dirs })
}

impl Vault {
    /// Recheck the same nested ignore rules as discovery, descending only
    /// into the ancestors of the requested files. Compare exact logical
    /// names as well, so a normalized path cannot expand a grant.
    pub fn sources_visible<'a>(
        root: &Path,
        paths: impl IntoIterator<Item = &'a str>,
    ) -> Result<bool> {
        let paths: HashSet<_> = paths.into_iter().collect();
        let mut selected = HashSet::new();
        for path in &paths {
            let Some(rel) = path.strip_prefix("sources/") else {
                return Ok(false);
            };
            let file = root.join(rel);
            for p in file.ancestors().take_while(|p| *p != root) {
                if !selected.insert(p.to_owned()) {
                    break;
                }
            }
        }
        let found = source_tree(root, Some(selected))?.files;
        Ok(found.len() == paths.len() && found.iter().all(|p| paths.contains(p.as_str())))
    }

    pub fn is_supported_source_extension(path: &Path) -> bool {
        path.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| {
                matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "txt")
            })
    }

    pub(super) fn verify_within_root(
        root: &Path,
        candidate: &Path,
        forbid_keystave_dir: bool,
    ) -> Result<()> {
        let canon_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let canon_ks = canon_root.join(".keystave");

        let mut probe = Some(candidate);
        while let Some(p) = probe {
            if p.exists() {
                let canon_p = fs::canonicalize(p)?;
                if !canon_p.starts_with(&canon_root) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "path escapes project root: {}",
                        candidate.display()
                    )));
                }
                if forbid_keystave_dir && canon_p.starts_with(&canon_ks) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "source path cannot enter .keystave/: {}",
                        candidate.display()
                    )));
                }
                break;
            }
            probe = p.parent();
        }
        Ok(())
    }

    pub fn resolve_rel_path_in_root(root: &Path, rel_path: &str) -> Result<PathBuf> {
        if rel_path.contains('\0') {
            return Err(KeystaveError::InvalidInput(
                "invalid path containing NUL byte".to_string(),
            ));
        }
        let norm = rel_path
            .trim()
            .replace('\\', "/")
            .trim_start_matches("./")
            .trim_start_matches('/')
            .to_string();
        if norm.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "empty document path".to_string(),
            ));
        }

        if let Some(rest) = norm.strip_prefix("cases/") {
            if rest.is_empty()
                || rest.contains('/')
                || rest.starts_with('.')
                || rest == ".."
                || !rest.ends_with(".md")
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid case path '{rel_path}'"
                )));
            }
            let candidate = root.join(".keystave").join("cases").join(rest);
            Self::verify_within_root(root, &candidate, false)?;
            return Ok(candidate);
        }

        if let Some(rest) = norm.strip_prefix("principles/") {
            if rest.is_empty()
                || rest.contains('/')
                || rest.starts_with('.')
                || rest == ".."
                || !rest.ends_with(".md")
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid principles path '{rel_path}'"
                )));
            }
            let candidate = root.join(".keystave").join("principles").join(rest);
            Self::verify_within_root(root, &candidate, false)?;
            return Ok(candidate);
        }

        if let Some(rest) = norm.strip_prefix("what-if/") {
            if rest.is_empty()
                || rest.contains('/')
                || rest.starts_with('.')
                || rest == ".."
                || !rest.ends_with(".md")
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid what-if path '{rel_path}'"
                )));
            }
            let candidate = root.join(".keystave").join("what-if").join(rest);
            Self::verify_within_root(root, &candidate, false)?;
            return Ok(candidate);
        }

        if let Some(rest) = norm.strip_prefix("sources/") {
            if rest.is_empty() {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid source file path '{rel_path}'"
                )));
            }
            for seg in rest.split('/') {
                if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
                    return Err(KeystaveError::InvalidInput(format!(
                        "invalid source path segment in '{rel_path}'"
                    )));
                }
            }
            let candidate = root.join(rest);
            if !Self::is_supported_source_extension(&candidate) {
                return Err(KeystaveError::InvalidInput(format!(
                    "unsupported source file extension in '{rel_path}' (expected .md, .markdown, or .txt)"
                )));
            }
            Self::verify_within_root(root, &candidate, true)?;
            return Ok(candidate);
        }

        Err(KeystaveError::InvalidInput(format!(
            "invalid document path '{rel_path}'; expected sources/..., cases/*.md, or principles/*.md"
        )))
    }

    pub fn resolve_source_dir_in_root(root: &Path, dir_rel: &str) -> Result<(String, PathBuf)> {
        if dir_rel.contains('\0') {
            return Err(KeystaveError::InvalidInput(
                "invalid directory path containing NUL byte".to_string(),
            ));
        }
        let mut norm = dir_rel.trim().replace('\\', "/");
        while let Some(stripped) = norm.strip_prefix("./") {
            norm = stripped.to_string();
        }
        let norm = norm.trim_matches('/');
        let sub = if norm.is_empty() || norm == "." || norm == "sources" {
            ""
        } else if let Some(rest) = norm.strip_prefix("sources/") {
            rest.trim_matches('/')
        } else {
            norm
        };
        if sub.is_empty() {
            return Ok((String::new(), root.to_path_buf()));
        }
        for seg in sub.split('/') {
            if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
                return Err(KeystaveError::InvalidInput(format!(
                    "invalid source directory path '{dir_rel}'"
                )));
            }
        }
        let candidate = root.join(sub);
        Self::verify_within_root(root, &candidate, true)?;
        Ok((sub.to_string(), candidate))
    }

    pub fn rel_path_from_abs(root: &Path, abs_path: &Path) -> Option<String> {
        let rel = abs_path
            .strip_prefix(root)
            .ok()
            .map(Path::to_path_buf)
            .or_else(|| {
                let canon_root = fs::canonicalize(root).ok()?;
                if let Ok(stripped) = abs_path.strip_prefix(&canon_root) {
                    return Some(stripped.to_path_buf());
                }
                let canon_abs = fs::canonicalize(abs_path).ok()?;
                canon_abs
                    .strip_prefix(&canon_root)
                    .ok()
                    .map(Path::to_path_buf)
            })?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            return None;
        }
        if let Some(rest) = rel_str.strip_prefix(".keystave/cases/") {
            return (!rest.is_empty()
                && !rest.contains('/')
                && !rest.starts_with('.')
                && rest.ends_with(".md"))
            .then(|| format!("cases/{rest}"));
        }
        if let Some(rest) = rel_str.strip_prefix(".keystave/principles/") {
            return (!rest.is_empty()
                && !rest.contains('/')
                && !rest.starts_with('.')
                && rest.ends_with(".md"))
            .then(|| format!("principles/{rest}"));
        }
        if let Some(rest) = rel_str.strip_prefix(".keystave/what-if/") {
            return (!rest.is_empty()
                && !rest.contains('/')
                && !rest.starts_with('.')
                && rest.ends_with(".md"))
            .then(|| format!("what-if/{rest}"));
        }
        if rel
            .components()
            .any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        {
            return None;
        }
        Self::is_supported_source_extension(abs_path).then(|| format!("sources/{rel_str}"))
    }
}

const GITIGNORE_BEGIN_MARKER: &str = "# >>> keystave managed";
const GITIGNORE_END_MARKER: &str = "# <<< keystave managed";

pub(super) fn ensure_managed_keystave_gitignore(path: &Path) -> Result<()> {
    let managed = templates::KEYSTAVE_DIR_GITIGNORE.trim_end();
    if !path.exists() {
        return atomic_write_string(path, &format!("{managed}\n"));
    }
    let existing = fs::read_to_string(path)?;
    let next = if let (Some(start), Some(end_rel)) = (
        existing.find(GITIGNORE_BEGIN_MARKER),
        existing.find(GITIGNORE_END_MARKER),
    ) {
        if start < end_rel {
            let after_end = end_rel + GITIGNORE_END_MARKER.len();
            let prefix = &existing[..start];
            let suffix = existing[after_end..]
                .strip_prefix('\n')
                .unwrap_or(&existing[after_end..]);
            if suffix.is_empty() {
                format!("{prefix}{managed}\n")
            } else {
                format!("{prefix}{managed}\n{suffix}")
            }
        } else {
            format!("{}\n\n{managed}\n", existing.trim_end())
        }
    } else if existing.trim().is_empty() {
        format!("{managed}\n")
    } else {
        format!("{}\n\n{managed}\n", existing.trim_end())
    };
    if next != existing {
        atomic_write_string(path, &next)?;
    }
    Ok(())
}

pub(super) fn write_if_missing(path: &Path, content: &str) -> Result<()> {
    if !path.exists() {
        atomic_write_string(path, content)?;
    }
    Ok(())
}

pub(super) fn write_private_if_missing(path: &Path, content: &str) -> Result<()> {
    if !path.exists() {
        write_private_file_atomic(path, content.as_bytes())?;
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
    Ok(())
}

pub(crate) fn ensure_private_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

pub(crate) fn write_private_file_atomic(target: &Path, bytes: &[u8]) -> Result<()> {
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("private");
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_path = target.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)?;
        if let Err(err) = f
            .write_all(bytes)
            .and_then(|()| f.sync_all())
            .and_then(|()| fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600)))
            .and_then(|()| fs::rename(&tmp_path, target))
        {
            let _ = fs::remove_file(&tmp_path);
            return Err(err.into());
        }
    }
    #[cfg(not(unix))]
    {
        if let Err(err) = fs::write(&tmp_path, bytes).and_then(|()| fs::rename(&tmp_path, target)) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err.into());
        }
    }
    Ok(())
}

pub(crate) fn atomic_write_string(path: &Path, content: &str) -> Result<()> {
    atomic_write_checked(path, content, |_| Ok(()))
}

pub(super) fn atomic_write_checked(
    path: &Path,
    content: &str,
    before_rename: impl FnOnce(&fs::File) -> Result<()>,
) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    use std::io::Write;
    let mut tmp_path = path.with_added_extension("tmp");
    // A concurrent writer or a previous crash can leave a file at the usual path.
    // Never truncate it or follow a link supplied by the project.
    if tmp_path.is_file() {
        tmp_path = path.with_added_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    }
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        if let Ok(metadata) = path.metadata() {
            use std::os::unix::fs::PermissionsExt;
            options.mode(metadata.permissions().mode() & 0o777);
        }
    }
    let mut file = options.open(&tmp_path)?;
    let result = file
        .write_all(content.as_bytes())
        .map_err(KeystaveError::from)
        .and_then(|()| before_rename(&file));
    drop(file);
    let result = result.and_then(|()| {
        fs::rename(&tmp_path, path)?;
        Ok(())
    });
    if result.is_err() {
        let _ = fs::remove_file(tmp_path);
    }
    result
}
