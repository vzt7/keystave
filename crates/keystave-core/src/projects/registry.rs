//! Lock the stable sibling file, never the inode replaced by atomic publication.
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::Path;

use anyhow::{ensure, Context, Result};
use serde_json::Value;

use super::RegisteredProjectEntry as Entry;

fn document(home: &Path) -> Result<Value> {
    let path = home.join("projects.json");
    match fs::read(&path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).with_context(|| format!("Invalid {}", path.display()))
        }
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(Value::Array(vec![])),
        Err(err) => Err(err).with_context(|| format!("Cannot read {}", path.display())),
    }
}

fn rows(doc: &Value) -> Result<&Vec<Value>> {
    doc.get("projects")
        .unwrap_or(doc)
        .as_array()
        .context("Invalid projects.json: expected a project array")
}

fn valid(entry: &Entry) -> bool {
    !entry.project_id.trim().is_empty() && Path::new(&entry.path).is_absolute()
}

fn validate(entries: &[Entry]) -> Result<()> {
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    for entry in entries {
        ensure!(
            valid(entry) && ids.insert(&entry.project_id) && paths.insert(&entry.path),
            "Invalid projects.json: missing or duplicate project ID or absolute path"
        );
    }
    Ok(())
}

fn parse(doc: &Value) -> Result<Vec<Entry>> {
    let entries: Vec<Entry> = rows(doc)?
        .iter()
        .map(|v| serde_json::from_value(v.clone()))
        .collect::<Result<_, _>>()
        .context("Invalid project entry in projects.json")?;
    validate(&entries)?;
    Ok(entries)
}

/// Listing can still show healthy rows. Selection and writes require the whole file.
pub fn read_registered_projects_in_home(home: &Path) -> Vec<Entry> {
    let Ok(doc) = document(home) else {
        return vec![];
    };
    rows(&doc)
        .into_iter()
        .flatten()
        .filter_map(|v| serde_json::from_value(v.clone()).ok())
        .filter(valid)
        .collect()
}

pub(super) fn read_strict(home: &Path) -> Result<Vec<Entry>> {
    parse(&document(home)?)
}

pub(super) struct Registry<'a> {
    home: &'a Path,
    _lock: File,
    doc: Value,
    pub entries: Vec<Entry>,
}

impl<'a> Registry<'a> {
    pub fn open(home: &'a Path) -> Result<Self> {
        crate::vault::ensure_private_dir(home)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(home.join("projects.json.lock"))?;
        lock.lock()?;
        let doc = document(home)?;
        let entries = parse(&doc)?;
        Ok(Self {
            home,
            _lock: lock,
            doc,
            entries,
        })
    }

    pub fn save(&mut self) -> Result<()> {
        validate(&self.entries)?;
        let old = rows(&self.doc)?;
        let mut updated = Vec::with_capacity(self.entries.len());
        for entry in &self.entries {
            // Match either a relocated project or a refreshed ID at the same path.
            let mut row = old
                .iter()
                .find(|r| r["project_id"] == entry.project_id || r["path"] == entry.path)
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            for key in ["name", "mode", "description"] {
                row.remove(key);
            }
            if let Value::Object(fields) = serde_json::to_value(entry)? {
                row.extend(fields);
            }
            updated.push(Value::Object(row));
        }
        if self.doc.is_array() {
            self.doc = Value::Array(updated);
        } else {
            self.doc["projects"] = Value::Array(updated);
        }
        let serialized = serde_json::to_string_pretty(&self.doc)?;
        crate::vault::write_private_file_atomic(
            &self.home.join("projects.json"),
            format!("{serialized}\n").as_bytes(),
        )?;
        Ok(())
    }
}

pub fn write_registered_projects_in_home(home: &Path, entries: &[Entry]) -> Result<()> {
    let mut registry = Registry::open(home)?;
    registry.entries = entries.to_vec();
    registry.save()
}
