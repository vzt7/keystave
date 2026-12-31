//! Local, single-flight organizer. Authority lives outside the vault. A project's
//! resumable progress never contains the Markdown or decides what can be sent.
use anyhow::{bail, ensure, Context, Result};
use keystave_core::{
    is_untrusted_project_ks_home, scan_source_tree,
    vault::{OrganizerMatches, OrganizerState},
    Vault,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

mod checkpoint;
mod folders;
mod linking;
mod manual;
use linking::{LinkClaim, LinkProgress};

struct ReviewDetail {
    passages: BTreeMap<String, String>,
    changes: BTreeSet<String>,
    complete: bool,
}

const SETTLE_MS: u64 = 1_000;
// Active streams renew this lease. A closed workbench can only hold up
// recovery for one lease, even when the model takes much longer to answer.
const LEASE_MS: u64 = 120_000;
const SIDECAR: &str = ".keystave/organizer-queue.json";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// Force a byte-for-byte sweep after restart, a project change or a long idle
// interval, even on file systems with coarse timestamps. The timer is not part
// of the sidecar so an unmodified project never needs writes to stay current.
fn full_sweep(root: &Path) -> bool {
    static LAST: Mutex<Option<(PathBuf, Instant)>> = Mutex::new(None);
    let Ok(mut last) = LAST.lock() else {
        return true;
    };
    if last
        .as_ref()
        .is_some_and(|(path, at)| path == root && at.elapsed() < Duration::from_secs(300))
    {
        return false;
    }
    *last = Some((root.to_owned(), Instant::now()));
    true
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Retrieval {
    #[default]
    Local,
    Plugin,
    Off,
}

#[derive(Default, Serialize, Deserialize)]
struct Grant {
    #[serde(default)]
    manual: manual::Selection,
    enabled: bool,
    #[serde(default)]
    retrieval: Retrieval,
    folder: String,
    #[serde(default)]
    capture: Option<String>,
    #[serde(default)]
    rules: BTreeMap<String, bool>,
    #[serde(default)]
    renames: BTreeMap<String, (String, String)>,
    provider: String,
    // Host-side digest binds the queue to this project and protects OrganizerState
    // against substitution. During atomic replacement either crash image may exist.
    digest: Option<String>,
    preparing: Option<String>,
    // Mount can avoid loading a large sidecar when all accounts are in the cases.
    #[serde(default)]
    deferred_reports: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Progress {
    // Late transport errors cannot turn a committed job into another attempt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    settled: Option<String>,
    #[serde(default)]
    linking: LinkProgress,
    #[serde(default = "linking::Reviews::legacy")]
    reviews: linking::Reviews,
    files: BTreeMap<String, Task>,
    claim: Option<Claim>,
    last: Option<Last>,
}

#[derive(Serialize, Deserialize)]
struct Last {
    path: String,
    nodes: usize,
    edges: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    topics: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Claim {
    #[serde(default)]
    manual: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    linking: Option<LinkClaim>,
    token: String,
    path: String,
    until: u64,
    #[serde(default, skip_serializing_if = "OrganizerMatches::is_empty")]
    matches: OrganizerMatches,
}

#[derive(Default, Serialize, Deserialize)]
struct Task {
    // Only points supported by the latest extraction can receive new edges.
    // Acknowledging a stale point cannot turn it back into evidence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supported: Option<BTreeSet<String>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    concepts: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    candidates: BTreeSet<(String, String)>,
    // Accepted only while reading a pre-index checkpoint.
    #[serde(default, skip_serializing)]
    findings: Vec<linking::Finding>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    junctions: BTreeSet<(String, String)>,
    // A pending continuation can share an ID with an independent finding.
    // Resolving that pair must never dismiss the other finding.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    independent_reviews: BTreeSet<String>,
    state: OrganizerState,
    digest: String,
    completed: String,
    stamp: Option<Stamp>,
    due: Option<u64>,
    failures: usize,
    blocked: Option<String>,
    review: Vec<String>,
    #[serde(default)]
    reviewed_at_ms: u64,
}

impl Task {
    fn review_id(&self, path: &str, reason: &str) -> String {
        digest(format!("{path}\0{}\0{}\0{reason}", self.digest, self.reviewed_at_ms).as_bytes())
    }

    // One notice per note for uncertain continuations. Dismissing it
    // leaves nominations and any independent node findings intact.
    fn overlap_ids(&self) -> BTreeSet<&str> {
        self.junctions
            .iter()
            .flat_map(|(a, b)| [a.as_str(), b.as_str()])
            .filter(|id| !self.independent_reviews.contains(*id))
            .collect()
    }

    fn overlap_id(&self, path: &str) -> String {
        self.review_id(
            path,
            &format!(
                "overlap\0{}",
                self.overlap_ids()
                    .into_iter()
                    .collect::<Vec<_>>()
                    .join("\0")
            ),
        )
    }

    fn block(&mut self, reason: &str) {
        if self.failures > 0 {
            self.review.clear();
        }
        self.blocked = Some(reason.to_owned());
        self.due = None;
        self.stamp = None;
        self.failures = 0;
    }

    fn observe(&mut self, path: &str, digest: String, now: u64) {
        if self.digest == digest && self.blocked.is_none() {
            return;
        }
        self.digest = digest;
        self.blocked = None;
        // A moved note can disappear and return while waiting for its first
        // reconciliation. Even identical bytes then require new citation paths.
        let moved = !self.state.path().is_empty() && self.state.path() != path;
        self.due = (moved || self.completed != self.digest).then_some(now + SETTLE_MS);
        if self.due.is_some() || self.failures > 0 {
            self.review.clear();
        }
        self.failures = 0;
    }
}

#[derive(PartialEq, Eq, Serialize, Deserialize)]
struct Stamp {
    bytes: u64,
    modified: Option<u128>,
    #[cfg(unix)]
    changed: (i64, i64),
}

pub(crate) struct Job {
    pub manual: bool,
    pub token: String,
    pub path: String,
    pub content: String,
    pub state: OrganizerState,
}

// Defer JSON, file probes and revision tokens until a row is visible.
enum ReviewRow<'a> {
    Note(&'a str, &'a str, Option<&'a Task>),
    Overlap(&'a str, &'a Task),
    Cause(&'a linking::Finding),
    Join(&'a linking::Pair),
}

pub(crate) struct Queue {
    pub(crate) allow_auto: bool,
    root: PathBuf,
    disk_project_id: String,
    home: PathBuf,
    grant_path: PathBuf,
    provider: String,
    lock: Option<File>,
    grant: Grant,
    progress: Progress,
    untrusted_progress: bool,
    checkpoint_pending: bool,
}

fn sidecar(root: &Path) -> Result<PathBuf> {
    let dir = root.join(".keystave");
    ensure!(dir.canonicalize()? == dir, "Invalid organizer directory");
    Ok(root.join(SIDECAR))
}

fn settings_path(home: &Path, root: &Path, project_id: &str) -> Result<PathBuf> {
    let key = blake3::hash(&serde_json::to_vec(&(root, project_id))?);
    Ok(home.join(format!("organizer-{key}.json")))
}

fn check_folder(folder: &str) -> Result<()> {
    ensure!(
        folder.is_empty()
            || (folder == folder.trim()
                && !folder.contains(['\\', ':', '#', '"'])
                && !folder.chars().any(char::is_control)
                && folder.split('/').all(|part| !part.is_empty()
                    && !part.starts_with('.')
                    && !matches!(part, "target" | "node_modules" | "dist"))),
        "Invalid organizer folder"
    );
    Ok(())
}

impl Progress {
    // Only authenticated extraction checkpoints can establish a historical
    // baseline. A scan's latest observed digest is never evidence.
    fn verify_history(&self, vault: &mut Vault) -> Result<bool> {
        Ok(vault.verify_organizer_history(
            self.files
                .iter()
                .filter_map(|(path, t)| (t.state.path() == path).then_some(&t.state)),
        )?)
    }
}

impl Grant {
    fn read_progress(
        &mut self,
        root: &Path,
        lock: Option<&File>,
    ) -> Result<Option<(Progress, bool)>> {
        let bytes = read_regular(&sidecar(root)?)?;
        let actual = bytes.as_ref().map(|b| digest(b));
        let pending = actual != self.digest && (actual.is_none() || actual != self.preparing);
        if pending && !self.prepared_checkpoint(root, lock, actual.as_deref())? {
            // Never deserialize ownership data from git or another project.
            return Ok(None);
        }
        self.digest = actual;
        self.preparing = None;
        let progress = match bytes {
            Some(bytes) => serde_json::from_slice(&bytes)?,
            None => Progress::default(),
        };
        Ok(Some((progress, pending)))
    }

    fn eligible(&self, path: &str) -> bool {
        let Some(rel) = path.strip_prefix("sources/") else {
            return false;
        };
        self.includes(rel)
            && Path::new(rel)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    }
}

impl Queue {
    // Window close can race a long-running poll holding the queue lock. The
    // atomically replaced grant is enough to decide whether to keep the window,
    // never to authorize sending or writing data.
    fn read_grant(home: &Path, root: &Path, project_id: &str) -> Result<Option<Grant>> {
        if is_untrusted_project_ks_home(home, Some(root)) {
            return Ok(None);
        }
        let path = settings_path(home, &root.canonicalize()?, project_id)?;
        Ok(read_regular(&path)?
            .map(|bytes| serde_json::from_slice(&bytes))
            .transpose()?)
    }

    pub(crate) fn tray_enabled(
        home: &Path,
        root: &Path,
        project_id: &str,
        provider: &str,
    ) -> Result<bool> {
        Ok(
            Self::read_grant(home, root, project_id)?.is_some_and(|grant| {
                (grant.enabled && grant.provider == provider)
                    || (grant.manual.pending && grant.manual.provider == provider)
            }),
        )
    }

    /// Capture is independent of the background job, including when its queue
    /// needs recovery, the model is offline or another process holds a lease.
    pub(crate) fn capture_folder(home: &Path, root: &Path, project_id: &str) -> Result<String> {
        let Some(grant) = Self::read_grant(home, root, project_id)? else {
            return Ok("Inbox".into());
        };
        let dest = grant.destination();
        check_folder(dest)?;
        Ok(dest.to_owned())
    }

    pub(crate) fn open(home: &Path, root: &Path, project_id: &str, provider: &str) -> Result<Self> {
        let root = root.canonicalize()?;
        let grant_path = settings_path(home, &root, project_id)?;
        let mut queue = Self {
            allow_auto: true,
            disk_project_id: keystave_core::resolve_vault_project_id_from_root(&root),
            root,
            home: home.to_owned(),
            grant_path,
            provider: provider.to_owned(),
            lock: None,
            grant: Grant {
                folder: "Inbox".into(),
                ..Grant::default()
            },
            progress: Progress::default(),
            untrusted_progress: false,
            checkpoint_pending: false,
        };
        if queue.grant_path.try_exists()? {
            queue.load()?;
        }
        queue
            .progress
            .linking
            .refresh_ranking(&mut queue.progress.claim);
        // An enabled embedding provider is already a user's choice. Never
        // override a saved local, plugin or keyword-only preference.
        if queue.grant.provider.is_empty() {
            let plugin = keystave_core::load_semantic_config(home, Some(&queue.root));
            if plugin.enabled && plugin.provider != keystave_core::SemanticProviderKind::Builtin {
                queue.grant.retrieval = Retrieval::Plugin;
            }
        }
        Ok(queue)
    }

    fn load(&mut self) -> Result<()> {
        if self.lock.is_some() {
            return Ok(());
        }
        ensure!(
            !is_untrusted_project_ks_home(&self.home, Some(&self.root)),
            "Untrusted organizer settings directory"
        );
        fs::create_dir_all(&self.home)?;
        self.lock = Some(checkpoint::acquire(&self.grant_path)?);
        if let Some(bytes) = read_regular(&self.grant_path)? {
            self.grant = serde_json::from_slice(&bytes)?;
        } else {
            return Ok(());
        }
        let Some((progress, pending)) = self.grant.read_progress(&self.root, self.lock.as_ref())?
        else {
            self.untrusted_progress = true;
            return Ok(());
        };
        self.progress = progress;
        if pending {
            self.finalize_checkpoint();
        }
        // A review opened after a crash must not wait for a background
        // poll to release an abandoned lease.
        let expired = self.expire_claim(now_ms());
        let p = &mut self.progress;
        if p.reviews.load(&mut p.files, &p.linking) || expired {
            self.persist()?;
        }
        Ok(())
    }

    // A mount must not create a queue, change its settings or lease a job.
    pub(crate) fn restore_history(home: &Path, project: &str, vault: &mut Vault) -> Result<bool> {
        if vault.is_read_only_newer_format() {
            return Ok(false);
        }
        let Some(mut grant) = Self::read_grant(home, vault.root(), project)?
            .filter(|g| g.digest.is_some() || g.preparing.is_some())
        else {
            return Ok(false);
        };
        let root = vault.root().canonicalize()?;
        let lock = checkpoint::mount_receipt(&settings_path(home, &root, project)?);
        if lock.is_none() && !grant.deferred_reports && !vault.needs_organizer_history()? {
            return Ok(false);
        }
        let Some((progress, _)) = grant.read_progress(&root, lock.as_ref())? else {
            return Ok(false);
        };
        progress.verify_history(vault)
    }

    fn persist(&mut self) -> Result<()> {
        self.update_grant();
        let data = self.progress.encode()?;
        let next = digest(data.as_bytes());
        if self.grant.digest.as_ref() == Some(&next) {
            return Ok(());
        }
        // Scanning and hashing can outlive the controller's write-origin
        // check. Do not stage a new grant for an upgraded or replaced vault.
        let target = sidecar(&self.root)?;
        ensure!(
            keystave_core::resolve_vault_project_id_from_root(&self.root) == self.disk_project_id,
            "Organizer project changed"
        );
        Vault::ensure_project_format_writable(&self.root)?;
        self.grant.preparing = Some(next.clone());
        write_private(&self.grant_path, &serde_json::to_vec(&self.grant)?)?;
        write_private(&target, data.as_bytes())?;
        self.grant.digest = Some(next);
        self.grant.preparing = None;
        write_private(&self.grant_path, &serde_json::to_vec(&self.grant)?)
    }

    pub(crate) fn configure(&mut self, enabled: bool, folder: &str) -> Result<()> {
        check_folder(folder)?;
        self.load()?;
        self.set_scope(enabled, folder, BTreeMap::new())
    }

    fn set_scope(
        &mut self,
        enabled: bool,
        folder: &str,
        rules: BTreeMap<String, bool>,
    ) -> Result<()> {
        if self.grant.folder != folder || self.grant.rules != rules {
            self.progress.linking.reset_plan();
        }
        self.grant.folder = folder.to_owned();
        self.grant.rules = rules;
        if enabled {
            ensure!(!self.provider.is_empty(), "Choose an organizer model first");
            self.grant.provider.clone_from(&self.provider);
            if self.untrusted_progress {
                self.grant.digest = None;
                self.grant.preparing = None;
                self.untrusted_progress = false;
                self.grant.manual = manual::Selection::default();
            }
        }
        self.grant.enabled = enabled;
        self.progress.claim = self.progress.claim.take().filter(|claim| claim.manual);
        if !self.untrusted_progress && (enabled || self.grant.digest.is_some()) {
            self.persist()?;
        }
        write_private(&self.grant_path, &serde_json::to_vec(&self.grant)?)
    }

    pub(crate) fn prepare_model(&self, bridge: &crate::TauriHostBridge) {
        if self.automatic() && self.grant.retrieval == Retrieval::Local {
            bridge.organizer_index.download.advance(&self.home, false);
        }
    }

    pub(crate) fn plugin_retrieval(&self) -> bool {
        self.grant.retrieval == Retrieval::Plugin
    }

    fn enabled(&self) -> bool {
        self.grant.enabled && self.provider == self.grant.provider && !self.untrusted_progress
    }

    fn automatic(&self) -> bool {
        self.allow_auto && self.enabled()
    }

    #[cfg(test)]
    fn status(&self) -> Value {
        self.status_page(None, 0).unwrap()
    }

    pub(crate) fn status_page(&self, vault: Option<&Vault>, page: usize) -> Result<Value> {
        const PAGE: usize = 20;
        let mut review = Vec::new();
        let mut pending = 0;
        let mut retryable = false;
        let progress = self.link_status(vault, &mut pending, &mut retryable, &mut review)?;
        // Newest local findings first, followed by a stable live graph order.
        // If the last item disappeared, return the preceding page.
        let ordinary = review.len();
        let total = ordinary + vault.map_or(Ok(0), Vault::organizer_projected_review_count)?;
        let pages = total.div_ceil(PAGE);
        let page = page.min(pages.saturating_sub(1));
        let offset = page * PAGE;
        if offset < ordinary {
            review.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        }
        let mut probes = BTreeMap::new();
        let mut review: Vec<_> = review
            .into_iter()
            .skip(offset)
            .take(PAGE)
            .map(|(_, entry)| {
                Ok(match entry {
                    ReviewRow::Join(pair) => {
                        self.join_review(vault.context("No project")?, pair, &mut probes)?
                            .0
                    }
                    ReviewRow::Cause(f) => f
                        .clone()
                        .with_reports(vault.context("No project")?, self)?
                        .row(self, &mut probes),
                    ReviewRow::Overlap(path, task) => {
                        json!({"path":path,"reason":"overlap","id":task.overlap_id(path)})
                    }
                    ReviewRow::Note(path, reason, t) => {
                        json!({"path":path,"reason":reason,"id":t.map(|t|t.review_id(path,reason))})
                    }
                })
            })
            .collect::<Result<_>>()?;
        if let Some(vault) = vault.filter(|_| review.len() < PAGE && total > ordinary) {
            review.extend(self.projected_rows(
                vault,
                offset.saturating_sub(ordinary),
                PAGE - review.len(),
                &mut probes,
            )?);
        }
        for row in &mut review {
            if row.get("cause").is_some() {
                if self.progress.claim.is_some() {
                    row["unavailable"] = json!("busy");
                    row["id"] = Value::Null;
                } else if row["id"].is_null() {
                    row["unavailable"] = json!("unverified");
                }
            }
        }
        Ok(json!({
            "review_page":page, "review_pages":pages, "review_total":total,
            "checkpoint_pending":self.checkpoint_pending,
            "enabled": self.enabled(),
            "manual": self.manual_pending(),
            "retrieval": self.grant.retrieval,
            "folder": self.grant.folder,
            "capture": self.grant.destination(),
            "rules": self.grant.rules,
            "configured": !self.grant.provider.is_empty(),
            "reauthorize": self.grant.enabled && !self.enabled(),
            "pending": pending, "progress":progress, "review": review, "retryable": retryable,
            "last": self.progress.last.as_ref().filter(|last| self.visible(&last.path))
        }))
    }

    // Read only the selected pair. Ordinary status, sidecars and link jobs
    // must never contain raw passages. All paths come from this visible row.
    fn review_detail(&self, vault: &Vault, row: &Value) -> Result<ReviewDetail> {
        let cause = row["cause"]["id"].as_str().context("Missing cause")?;
        let effect = row["effect"]["id"].as_str().context("Missing effect")?;
        let refs = |key: &str| {
            row[key]["sources"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
        };
        let citations: Vec<_> = ["cause", "via", "effect"]
            .into_iter()
            .flat_map(refs)
            .collect();
        let paths = citations
            .iter()
            .filter_map(|s| s.rsplit_once('#').map(|(p, _)| p))
            .collect::<BTreeSet<_>>();
        // A continuation can move before the next extraction. Use the
        // same anchors and bytes for the dispute check and the excerpts.
        let endpoints = [
            refs("cause").next().context("Missing cause citation")?,
            refs("effect").next().context("Missing effect citation")?,
        ];
        let via = refs("via").next();
        let current = (!row["via"].is_null()).then_some(endpoints);
        let mut notes = BTreeMap::new();
        let evidence = vault.organizer_review_evidence_at(
            effect,
            cause,
            current,
            row["statement"].as_str(),
            |path| {
                if !path.starts_with("sources/") || !paths.contains(path) {
                    return None;
                }
                let mut raw = String::new();
                let digest = read_note(&self.root, path, Some(&mut raw)).ok()?;
                if current.is_none()
                    && !row["id"].is_null()
                    && self.authorized_peer(path)?.source_digest() != digest
                {
                    return None;
                }
                let raw: std::rc::Rc<str> = raw.into();
                notes.insert(path.to_owned(), raw.clone());
                Some(raw)
            },
        )?;
        let mut changes = evidence.changes;
        if let Some(change) = row["change"].as_str() {
            changes.insert(change.to_owned());
        }
        // Show the evidence used to decide this pair before optional reports.
        // The same completeness check also runs immediately before a write.
        let required = changes
            .iter()
            .chain(&evidence.statements)
            .map(String::as_str)
            .chain(row["statement"].as_str())
            .chain(endpoints)
            .chain(via);
        // A pending statement with a dissenting duplicate cannot be
        // accepted by confirming only the positive author's passages.
        let mut complete = evidence.complete
            && (current.is_none() || via.is_some())
            && !(row["statement"].is_string() && row["change"].is_string());
        let mut passages = BTreeMap::new();
        let mut seen = BTreeSet::new();
        for (s, critical) in required
            .map(|s| (s, true))
            .chain(citations.into_iter().map(|s| (s, false)))
        {
            if !seen.insert(s) {
                continue;
            }
            if seen.len() > 8 {
                complete &= !critical;
                continue;
            }
            if !s.rsplit_once('#').is_some_and(|(p, _)| paths.contains(p)) {
                complete = false;
                continue;
            }
            match self.passage(s, critical, &notes) {
                Some(text) => {
                    passages.insert(s.to_owned(), text);
                }
                None => complete = false,
            }
        }
        Ok(ReviewDetail {
            changes,
            passages,
            complete,
        })
    }

    pub(crate) fn review_passages(
        &self,
        vault: &Vault,
        page: usize,
        p: &super::ipc_payloads::OrganizerPayload,
    ) -> Result<Value> {
        let mut result = self.status_page(Some(vault), page)?;
        let row = result["review"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|r| {
                !r["cause"].is_null()
                    && r["reason"].as_str() == p.reason.as_deref()
                    && r["id"].as_str() == p.token.as_deref()
            })
            .context("Review has expired")?;
        let detail = self.review_detail(vault, row)?;
        result["changes"] = json!(detail.changes);
        result["passages"] = json!(detail.passages);
        result["complete"] = json!(detail.complete);
        Ok(result)
    }

    fn passage(
        &self,
        citation: &str,
        critical: bool,
        notes: &BTreeMap<String, std::rc::Rc<str>>,
    ) -> Option<String> {
        use std::io::{BufRead, BufReader};
        let (path, anchor) = citation.rsplit_once('#')?;
        if !path.starts_with("sources/") {
            return None;
        }
        let (start, end) = keystave_core::vault::source_line_bounds(anchor, usize::MAX).ok()?;
        // Only additional reports not used by the dispute check need a
        // separate bounded read. Never retain raw notes beyond this view.
        let mut reader: Box<dyn BufRead + '_> = if let Some(note) = notes.get(path) {
            Box::new(note.as_bytes())
        } else {
            let file = File::open(source_path(&self.root, path).ok()?).ok()?;
            if !file.metadata().ok()?.is_file() {
                return None;
            }
            Box::new(BufReader::new(file))
        };
        for _ in 1..start {
            if reader.skip_until(b'\n').ok()? == 0 {
                return None;
            }
        }
        let mut bytes = Vec::new();
        let mut limited = reader.take(if critical { 16385 } else { 1024 });
        for _ in start..=end {
            if limited.read_until(b'\n', &mut bytes).ok()? == 0 {
                if critical {
                    return None;
                }
                break;
            }
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut excerpt: String = text
            .trim()
            .chars()
            .take(if critical { 4096 } else { 180 })
            .collect();
        if critical && (limited.limit() == 0 || text.trim().len() > excerpt.len()) {
            return None;
        }
        if text.trim().len() > excerpt.len() {
            excerpt.push('…');
        }
        (!excerpt.is_empty()).then_some(excerpt)
    }

    // Acknowledge just the reviewed finding. This grants no graph ownership
    // and cannot clear a failure, a missing source or a newer revision.
    pub(crate) fn acknowledge(&mut self, id: &str) -> Result<()> {
        let (path, index) = self
            .progress
            .files
            .iter()
            .filter(|(path, task)| {
                !task.review.is_empty()
                    && self.visible(path)
                    && task.blocked.is_none()
                    && task.failures == 0
            })
            .find_map(|(path, task)| {
                if !task.junctions.is_empty() && task.overlap_id(path) == id {
                    return Some((path.clone(), None));
                }
                task.review
                    .iter()
                    .position(|reason| task.review_id(path, reason) == id)
                    .map(|index| (path.clone(), Some(index)))
            })
            .context("Review is no longer current")?;
        let task = self.progress.files.get_mut(&path).unwrap();
        if let Some(i) = index {
            task.review.remove(i);
        } else {
            let mut remaining = std::mem::take(&mut task.review);
            let before = remaining.len();
            let hints = task.overlap_ids();
            remaining.retain(|s| s.strip_prefix('#').is_none_or(|id| !hints.contains(id)));
            task.review = remaining;
            ensure!(task.review.len() < before, "Review is no longer current");
        }
        self.persist()
    }

    pub(crate) fn retry(&mut self) -> Result<()> {
        let automatic = self.automatic();
        let paths: Vec<_> = self
            .progress
            .files
            .iter()
            .filter(|(path, task)| {
                task.failures > 0 && (self.manual(path) || (automatic && self.grant.eligible(path)))
            })
            .map(|(path, _)| path.clone())
            .collect();
        ensure!(automatic || !paths.is_empty(), "Organizer is paused");
        if automatic {
            self.progress.linking.retry();
        }
        for path in paths {
            let task = self.progress.files.get_mut(&path).unwrap();
            task.failures = 0;
            task.due = Some(now_ms());
            task.review.clear();
        }
        self.persist()
    }

    fn expire_claim(&mut self, now: u64) -> bool {
        let expired = self
            .progress
            .claim
            .as_ref()
            .is_some_and(|c| c.until > now + LEASE_MS || self.claim_path(&c.token).is_err());
        if expired {
            self.progress.claim = None;
        }
        expired
    }

    pub(crate) fn poll(&mut self, scan: bool) -> Result<Option<Job>> {
        if self.checkpoint_pending || (!self.automatic() && self.manual_pending() == 0) {
            return Ok(None);
        }
        let now = now_ms();
        let scan = scan && self.automatic();
        if scan {
            self.scan(now)?;
        }
        let expired = self.expire_claim(now);
        let mut job = None;
        let mut dirty = scan || expired;
        if self.progress.claim.is_none() {
            let ready = self
                .progress
                .files
                .iter()
                .filter_map(|(path, t)| {
                    let due = t.due.filter(|due| *due <= now)?;
                    let manual = self.manual(path);
                    (manual || (self.automatic() && self.grant.eligible(path)))
                        .then_some((!manual, due, path))
                })
                .min()
                .map(|(automatic, _, path)| (!automatic, path.to_owned()));
            if let Some((manual, path)) = ready {
                dirty = true;
                let token = Uuid::new_v4().to_string();
                self.progress.claim = Some(Claim {
                    manual,
                    path: path.clone(),
                    linking: None,
                    token: token.clone(),
                    until: now + LEASE_MS,
                    matches: OrganizerMatches::default(),
                });
                match self.validate(&token) {
                    Ok(current) => job = Some(current),
                    Err(_) => {
                        // A delayed claim can race a save, rename or new ignore rule.
                        self.progress.claim = None;
                        if manual {
                            self.finish_manual(&path);
                            if let Some(task) = self.progress.files.get_mut(&path) {
                                task.block("changed");
                            }
                        }
                        if self.automatic() && self.grant.eligible(&path) {
                            if let Some(task) = self.progress.files.get_mut(&path) {
                                task.stamp = None;
                            }
                            self.scan(now)?;
                        }
                    }
                }
            }
        }
        if dirty {
            self.persist()?;
        }
        Ok(job)
    }

    fn scan(&mut self, now: u64) -> Result<()> {
        sidecar(&self.root)?;
        let full = full_sweep(&self.root);
        let before = self.link_inputs();
        let files = scan_source_tree(&self.root)?
            .files
            .into_iter()
            .filter(|path| self.grant.eligible(path))
            .collect::<BTreeSet<_>>();
        let mut missing: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut added: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (path, task) in &mut self.progress.files {
            if !files.contains(path) {
                // An automatic sweep cannot mark a manual-only source missing.
                if !self.grant.eligible(path) {
                    continue;
                }
                if let Some(selected) = self.grant.manual.files.get_mut(path) {
                    *selected = None;
                }
                if !task.completed.is_empty()
                    && !self
                        .root
                        .join(path.strip_prefix("sources/").unwrap_or_default())
                        .exists()
                {
                    missing
                        .entry(task.completed.clone())
                        .or_default()
                        .push(path.clone());
                }
                task.block("missing");
            }
        }
        self.progress.files.retain(|path, task| {
            !self.grant.eligible(path)
                || task.blocked.as_deref() != Some("missing")
                || !task.completed.is_empty()
        });
        for path in &files {
            let task = self.progress.files.entry(path.clone()).or_default();
            let observed = observe_source(&self.root, path, task, now, full);
            if let Some(selected) = self.grant.manual.files.get_mut(path) {
                if observed.is_err() || selected.as_ref() != Some(&task.digest) {
                    *selected = None;
                }
            }
            if let Err(reason) = observed {
                task.block(reason);
                continue;
            }
            if task.completed.is_empty() {
                added
                    .entry(task.digest.clone())
                    .or_default()
                    .push(path.clone());
            }
        }
        // Match whole content only, never a file name or a similarity score.
        for (hash, old) in missing {
            let Some(new) = added.get(&hash) else {
                continue;
            };
            if old.len() != 1 || new.len() != 1 {
                for path in new {
                    self.progress
                        .files
                        .get_mut(path)
                        .unwrap()
                        .block("ambiguous");
                }
                continue;
            }
            let previous = self.progress.files.remove(&old[0]).unwrap();
            let target = self.progress.files.get_mut(&new[0]).unwrap();
            target.state = previous.state;
            target.concepts = previous.concepts;
            target.supported = previous.supported;
            target.candidates = previous.candidates;
            target.junctions = previous.junctions;
            target.completed = previous.completed;
            target.due = Some(now + SETTLE_MS);
        }
        if self.link_inputs() != before {
            self.progress.linking.reset_plan();
        }
        if let Some(claim) = &self.progress.claim {
            if let Some(linking) = &claim.linking {
                if !self.link_claim_current(linking) {
                    self.progress.claim = None;
                }
            } else if !self
                .progress
                .files
                .get(&claim.path)
                .is_some_and(|t| t.due.is_some_and(|d| d <= now))
            {
                self.progress.claim = None;
            }
        }
        Ok(())
    }

    fn verify_source(
        &self,
        token: &str,
        content: Option<&mut String>,
    ) -> Result<(&str, &OrganizerState)> {
        let path = self.claim_path(token)?;
        ensure!(
            (self.manual(path) || (self.automatic() && self.grant.eligible(path)))
                && Vault::sources_visible(&self.root, [path])?,
            "Source left organizer scope"
        );
        let task = self.progress.files.get(path).context("Missing task")?;
        let actual =
            read_note(&self.root, path, content).map_err(|reason| anyhow::anyhow!(reason))?;
        ensure!(actual == task.digest, "Source changed during organization");
        Ok((path, &task.state))
    }

    pub(crate) fn validate_for_relay(&self, token: &str) -> Result<()> {
        if let Some(batch) = self.link_claim(token)? {
            return self.validate_link_sources(batch);
        }
        self.verify_source(token, None)?;
        Ok(())
    }

    pub(crate) fn bind_matches(&mut self, token: &str, matches: OrganizerMatches) -> Result<()> {
        self.claim_path(token)?;
        self.progress.claim.as_mut().unwrap().matches = matches;
        self.persist()
    }

    pub(crate) fn matches(&self, token: &str) -> Result<&OrganizerMatches> {
        self.claim_path(token)?;
        Ok(&self.progress.claim.as_ref().unwrap().matches)
    }

    pub(crate) fn validate(&self, token: &str) -> Result<Job> {
        let mut content = String::new();
        let (path, state) = self.verify_source(token, Some(&mut content))?;
        Ok(Job {
            manual: self.progress.claim.as_ref().unwrap().manual,
            token: token.to_owned(),
            path: path.to_owned(),
            content,
            state: state.clone(),
        })
    }

    fn claim_path(&self, token: &str) -> Result<&str> {
        self.progress
            .claim
            .as_ref()
            .filter(|c| c.token == token && c.until > now_ms())
            .filter(|c| {
                if c.manual {
                    self.manual(&c.path)
                } else {
                    self.automatic()
                }
            })
            .map(|c| c.path.as_str())
            .context("Organizer job expired or was replaced")
    }

    // A heartbeat only prolongs the current claim. It does not authorize
    // sending or applying anything. Both actions recheck the full source.
    pub(crate) fn renew(&mut self, token: &str) -> Result<()> {
        self.claim_path(token)?;
        self.progress.claim.as_mut().unwrap().until = now_ms() + LEASE_MS;
        self.persist()
    }

    pub(crate) fn finish(
        &mut self,
        token: &str,
        state: OrganizerState,
        review: Vec<String>,
        nodes: usize,
        edges: usize,
        topics: Vec<String>,
    ) -> Result<()> {
        let path = self.claim_path(token)?.to_owned();
        let task = self.progress.files.get_mut(&path).context("Missing task")?;
        self.progress.linking.reset_plan();
        task.completed.clone_from(&task.digest);
        // A new checkpoint can verify an old observation even when
        // neither the source nor the graph changed during extraction.
        if state != task.state || state.has_deferred_reports() {
            self.progress.reviews.checked = None;
        }
        task.state = state;
        task.due = None;
        task.failures = 0;
        task.reviewed_at_ms = now_ms();
        task.review = review;
        self.finish_manual(&path);
        self.progress.claim = None;
        self.progress.last = Some(Last {
            path,
            nodes,
            edges,
            topics,
        });
        Ok(())
    }

    #[cfg(test)]
    fn complete(
        &mut self,
        token: &str,
        state: OrganizerState,
        review: Vec<String>,
        nodes: usize,
        edges: usize,
        topics: Vec<String>,
    ) -> Result<()> {
        self.finish(token, state, review, nodes, edges, topics)?;
        self.persist()
    }

    pub(crate) fn fail(&mut self, token: &str, reason: &str) -> Result<()> {
        if self.progress.settled.as_ref() == Some(&digest(token.as_bytes())) {
            return Ok(());
        }
        if self.link_claim(token)?.is_some() {
            return self.fail_links(reason);
        }
        let path = self.claim_path(token)?.to_owned();
        let task = self.progress.files.get_mut(&path).context("Missing task")?;
        // Deterministic rejections would otherwise repeat the exact same
        // request forever. Retry them only for a new revision or manual retry.
        let now = now_ms();
        task.due = matches!(reason, "failed" | "timeout").then(|| {
            let delay = [10, 30, 120, 600, 3600][task.failures.min(4)];
            now + delay * 1000
        });
        task.failures += 1;
        task.reviewed_at_ms = now;
        task.review = vec![reason.to_owned()];
        self.progress.claim = None;
        self.persist()
    }
}

fn digest(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

fn source_path(root: &Path, path: &str) -> Result<PathBuf> {
    ensure!(
        !path.contains(['#', '"']) && !path.chars().any(char::is_control),
        "Ambiguous source citation"
    );
    let resolved = Vault::resolve_rel_path_in_root(root, path)?;
    ensure!(resolved.canonicalize()? == resolved, "Symlinked source");
    Ok(resolved)
}

// Hash the full file even for very long lines. Allocate the text only when
// preparing a job or committing its results, never during a directory scan.
fn read_note(
    root: &Path,
    path: &str,
    mut content: Option<&mut String>,
) -> std::result::Result<String, &'static str> {
    let mut file =
        File::open(source_path(root, path).map_err(|_| "unreadable")?).map_err(|_| "unreadable")?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err("unreadable");
    }
    let mut hasher = blake3::Hasher::new();
    let mut buffer = [0u8; 8192];
    let mut carried = 0;
    let mut nonblank = false;
    loop {
        let count = match file.read(&mut buffer[carried..]) {
            Ok(0) if carried == 0 => break,
            Ok(0) => return Err("unreadable"),
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("unreadable"),
        };
        let end = carried + count;
        let text = match std::str::from_utf8(&buffer[..end]) {
            Ok(s) => s,
            // Only an incomplete trailing codepoint may cross reads.
            Err(e) if e.error_len().is_none() => {
                std::str::from_utf8(&buffer[..e.valid_up_to()]).unwrap()
            }
            Err(_) => return Err("unreadable"),
        };
        nonblank = nonblank || !text.trim().is_empty();
        hasher.update(text.as_bytes());
        if let Some(output) = content.as_deref_mut() {
            output.try_reserve(text.len()).map_err(|_| "unreadable")?;
            output.push_str(text);
        }
        let consumed = text.len();
        buffer.copy_within(consumed..end, 0);
        carried = end - consumed;
    }
    if !nonblank {
        return Err("empty");
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn source_stamp(root: &Path, path: &str) -> std::result::Result<Stamp, &'static str> {
    let meta = source_path(root, path)
        .and_then(|p| Ok(p.metadata()?))
        .map_err(|_| "unreadable")?;
    if !meta.is_file() {
        return Err("unreadable");
    }
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    Ok(Stamp {
        bytes: meta.len(),
        modified: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos()),
        #[cfg(unix)]
        changed: (meta.ctime(), meta.ctime_nsec()),
    })
}

fn observe_source(
    root: &Path,
    path: &str,
    task: &mut Task,
    now: u64,
    full: bool,
) -> std::result::Result<(), &'static str> {
    let stamp = source_stamp(root, path)?;
    if full || stamp.modified.is_none() || task.stamp.as_ref() != Some(&stamp) {
        task.observe(path, read_note(root, path, None)?, now);
        task.stamp = Some(stamp);
    }
    Ok(())
}

fn read_regular(path: &Path) -> Result<Option<Vec<u8>>> {
    match path.symlink_metadata() {
        Ok(meta) if !meta.is_file() => bail!("Expected a regular organizer file"),
        Ok(meta) => {
            ensure!(
                meta.len() < Vault::ORGANIZER_METADATA_LIMIT as u64,
                "Organizer metadata too large"
            );
            Ok(Some(fs::read(path)?))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub(crate) fn write_private(path: &Path, data: &[u8]) -> Result<()> {
    let tmp = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp)?;
    let result = (|| {
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    Ok(result?)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Project {
        _tmp: tempfile::TempDir,
        home: PathBuf,
        root: PathBuf,
    }

    impl Project {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let home = tmp.path().join("home");
            let root = tmp.path().join("notes");
            fs::create_dir_all(root.join(".keystave")).unwrap();
            fs::create_dir_all(root.join("Inbox")).unwrap();
            Self {
                _tmp: tmp,
                home,
                root,
            }
        }

        fn open(&self) -> Queue {
            Queue::open(&self.home, &self.root, "project", "provider").unwrap()
        }

        fn enabled(&self) -> Queue {
            let mut q = self.open();
            q.configure(true, "Inbox").unwrap();
            q
        }

        fn write(&self, path: &str, text: &str) {
            fs::write(self.root.join(path), text).unwrap();
        }
    }

    #[test]
    fn mounted_history_accepts_only_the_host_authenticated_checkpoint() -> Result<()> {
        let project = Project::new();
        let root = project.root.canonicalize()?;
        let mut queue = project.enabled();
        queue.persist()?;
        drop(queue);
        let mut grant = Queue::read_grant(&project.home, &root, "project")?.unwrap();
        assert!(grant.read_progress(&root, None)?.is_some());
        assert!(Queue::read_grant(&project.home, &root, "other")?.is_none());
        project.write(SIDECAR, "invalid external queue");
        assert!(grant.read_progress(&root, None)?.is_none());
        Ok(())
    }

    #[test]
    fn first_snapshot_after_rebuild_restores_only_authenticated_history() -> Result<()> {
        let project = Project::new();
        let bridge = crate::TauriHostBridge::open_workspace(
            project.home.clone(),
            Some(&project.root),
            900,
            600,
        )?;
        project.write("Inbox/pump.md", "甲厂事故 125：水压下降导致保护停机。");
        let file = project.root.join(".keystave/cases/organized-notes.md");
        let (legacy, ids) = bridge.with_controller(|wb| {
            let mut q = Queue::open(&wb.home_dir, &project.root, &wb.active_project_id, "local")?;
            q.configure(true, "Inbox")?;
            q.poll(true)?;
            let job = start(&mut q);
            let v = wb.vault.as_mut().unwrap();
            let result = v.apply_organizer(
                &job.path,
                &job.content,
                &job.state,
                serde_json::from_value(json!({"nodes":[
                    {"key":"p","kind":"fact","content":"水压下降","line_start":1,"line_end":1},
                    {"key":"s","kind":"fact","content":"保护停机","line_start":1,"line_end":1,
                        "edges":[{"relation":"causes","target":"p"}]}
                ]}))?,
            )?;
            // Pre-stamp cases have only the host checkpoint to bind both
            // observations. Recreate it against the exact historical bytes.
            let legacy = fs::read_to_string(&file)?
                .lines()
                .filter(|line| !line.contains("@cause-proof:"))
                .collect::<Vec<_>>()
                .join("\n")
                + "\n";
            fs::write(&file, &legacy)?;
            let mut state = serde_json::to_value(result.state)?;
            for mut node in keystave_core::parse_case_markdown(&legacy)?.nodes {
                node.line_number = 0;
                node.sources[0] = node.sources[0].strip_prefix(&job.path).unwrap().to_owned();
                state["fingerprints"][&node.id] = json!(blake3::hash(&serde_json::to_vec(&node)?)
                    .to_hex()
                    .to_string());
            }
            q.complete(
                &job.token,
                serde_json::from_value(state)?,
                vec![],
                2,
                1,
                vec![],
            )?;
            Ok((legacy, result.aliases))
        })?;
        let check = |command: &str, expected| -> Result<()> {
            let reply = bridge.dispatch_current(command, json!({}))?;
            let edges = reply["scene"]["edges"].as_array().unwrap();
            let active = edges
                .iter()
                .filter(|e| e["source_id"] == ids["p"] && e["target_id"] == ids["s"])
                .count();
            assert_eq!(active, expected, "{command}");
            assert_eq!(fs::read_to_string(&file)?, legacy);
            Ok(())
        };
        check("rebuild_active_vault_index", 1)?;
        let mut external = Vault::open(&project.root)?;
        external.rebuild()?;
        assert!(external.needs_organizer_history()?);
        check("snapshot_state", 1)?;
        assert!(!external.needs_organizer_history()?);
        // A second read without another commit must not churn revisions.
        let stable = external.db().project_revision()?;
        check("snapshot_state", 1)?;
        assert_eq!(external.db().project_revision()?, stable);
        project.write(SIDECAR, "invalid external queue");
        check("rebuild_active_vault_index", 0)?;
        external.rebuild()?;
        check("snapshot_state", 0)?;
        Ok(())
    }

    // Force only this test's debounce deadline to pass, with no real sleep.
    fn start(q: &mut Queue) -> Job {
        for item in q.progress.files.values_mut() {
            if item.due.is_some() {
                item.due = Some(0);
            }
        }
        q.poll(false).unwrap().unwrap()
    }

    #[test]
    fn scan_rechecks_format_and_identity_before_publishing_either_file() -> Result<()> {
        let p = Project::new();
        let _vault = Vault::init_bare(&p.root)?;
        let mut q = p.enabled();
        let grant = fs::read(&q.grant_path)?;
        let queue = fs::read(p.root.join(SIDECAR))?;
        p.write("Inbox/new.md", "new");
        q.scan(now_ms())?;
        let file = p.root.join(".keystave/project.json");
        let mut meta: Value = serde_json::from_slice(&fs::read(&file)?)?;
        meta["keystave"]["format"] = json!(999);
        fs::write(&file, meta.to_string())?;
        assert!(q.persist().is_err());
        meta["keystave"]["format"] = json!(1);
        meta["project_id"] = json!("replacement");
        fs::write(&file, meta.to_string())?;
        assert!(q.persist().is_err());
        assert_eq!(fs::read(&q.grant_path)?, grant);
        assert_eq!(fs::read(p.root.join(SIDECAR))?, queue);
        Ok(())
    }

    #[test]
    fn recovery_settles_auto_and_manual_jobs_before_retrying_or_scanning() -> Result<()> {
        for manual in [false, true] {
            let p = Project::new();
            let mut vault = Vault::init_bare(&p.root)?;
            p.write("Inbox/stop.md", "保护停机。\nOnly stored in the source.");
            let mut q = if manual { p.open() } else { p.enabled() };
            if manual {
                q.enqueue(&["sources/Inbox/stop.md".into()])?;
            } else {
                q.poll(true)?;
            }
            let job = start(&mut q);
            assert_eq!(job.manual, manual);
            let grant = q.grant_path.clone();
            let before = fs::read(&grant)?;
            let apply = |queue: &mut Queue, vault: &mut Vault| {
                let mut result = vault.apply_organizer(
                    &job.path, &job.content, &job.state,
                    serde_json::from_value(json!({"nodes":[
                        {"key":"stop","kind":"fact","content":"保护停机","line_start":1,"line_end":1}
                    ]}))?,
                )?;
                queue.record_evidence(vault, &job.token, &mut result, BTreeMap::new())?;
                queue.finish(&job.token, result.state, vec![], 1, 0, result.topics)
            };
            // An error in the host's post-extraction bookkeeping must roll
            // back the same batch, preserving the still-live lease on disk.
            assert!(q
                .commit(&mut vault, |queue, vault| {
                    apply(queue, vault)?;
                    bail!("interrupted bookkeeping")
                })
                .is_err());
            drop(q);
            assert!(!p.root.join(".keystave/cases/organized-notes.md").exists());
            let mut q = p.open();
            q.validate(&job.token)?;
            // Fail just the final grant rename, even on a privileged test
            // runner. Leave the real old grant and the project lock in place.
            q.grant_path = p.home.join("missing/grant");
            q.commit(&mut vault, apply)?;
            assert_eq!(q.status()["checkpoint_pending"], true);
            assert!(q.poll(true)?.is_none());
            assert_eq!(fs::read(&grant)?, before);
            let image = fs::read_to_string(p.root.join(SIDECAR))?;
            assert!(!image.contains("Only stored in the source."));
            assert!(!image.contains(&job.token));
            drop((q, vault));
            // A receipt authorizes the exact committed bytes, even if a
            // substituted file parses as a well-formed progress record.
            p.write(SIDECAR, &format!("{image}\n"));
            assert!(p.open().untrusted_progress);
            p.write(SIDECAR, &image);
            let mut vault = Vault::open(&p.root)?;
            Queue::restore_history(&p.home, "project", &mut vault)?;
            if manual {
                let changed = Queue::open(&p.home, &p.root, "project", "different")?;
                assert!(!changed.grant.manual.pending);
                assert!(changed.validate(&job.token).is_err());
            }
            let mut q = p.open();
            assert_ne!(fs::read(&grant)?, before);
            assert_eq!(q.status()["checkpoint_pending"], false);
            q.fail(&job.token, "failed")?;
            assert!(q.validate(&job.token).is_err());
            assert!(q.poll(true)?.is_none());
            assert_eq!(q.status()["pending"], 0);
            assert_eq!(q.status()["review"], json!([]));
            let task = &q.progress.files[&job.path];
            assert!(task.due.is_none() && task.completed == task.digest);
            assert_eq!(task.state.source_digest(), task.digest);
            assert_eq!(task.supported.as_ref().unwrap().len(), 1);
            assert_eq!(
                vault.db().connection().query_row(
                    "SELECT COUNT(*) FROM mutation_log",
                    [],
                    |row| row.get::<_, i64>(0)
                )?,
                1
            );
            if manual {
                assert!(q.grant.manual.files[&job.path].is_none());
                assert!(!q.grant.manual.pending);
                assert_eq!(q.enqueue(&[job.path])?["skipped"], 1);
            }
        }
        Ok(())
    }

    #[test]
    fn manual_selection_promotes_queued_work_and_keeps_one_live_lease() {
        let p = Project::new();
        for name in ["Inbox/a.md", "Inbox/b.md", "Inbox/c.md", "manual.txt"] {
            p.write(name, name);
        }
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let first = start(&mut q);
        let c = "sources/Inbox/c.md".to_string();
        let outside = "sources/manual.txt".to_string();
        let selection = [first.path.clone(), c.clone(), c.clone(), outside.clone()];
        let counts = q.enqueue(&selection).unwrap();
        let receipt = q.status();
        assert_eq!(counts, json!({"queued":2,"reused":1,"skipped":0}));
        assert_eq!(receipt["manual"], 2);
        assert_eq!(receipt["pending"], 4);
        assert_eq!(receipt["progress"]["total"], 4);
        assert!(!q.validate(&first.token).unwrap().manual);
        assert!(q.poll(true).unwrap().is_none());
        assert_eq!(q.enqueue(&selection).unwrap()["reused"], 3);
        q.complete(&first.token, first.state, vec![], 0, 0, vec![])
            .unwrap();
        drop(q);

        let mut q = p.open();
        for path in [c, outside] {
            let job = q.poll(true).unwrap().unwrap();
            assert!(job.manual);
            assert_eq!(job.path, path);
            q.complete(&job.token, job.state, vec![], 0, 0, vec![])
                .unwrap();
        }
        let last = q.poll(false).unwrap().unwrap();
        assert!(!last.manual);
        assert_eq!(last.path, "sources/Inbox/b.md");
        q.complete(&last.token, last.state, vec![], 0, 0, vec![])
            .unwrap();
        assert_eq!(q.status()["progress"]["extracted"], 4);
        assert_eq!(q.enqueue(&selection).unwrap()["skipped"], 3);
        assert!(q.poll(true).unwrap().is_none());
    }

    #[test]
    fn manual_consent_is_bound_to_exact_source_provider_and_project_checkpoint() {
        let p = Project::new();
        p.write("note.markdown", "manual");
        p.write("outside.md", "untouched");
        let mut q = p.open();
        let source = ["sources/note.markdown".to_owned()];
        for bad in [
            "sources/../note.markdown",
            "cases/note.md",
            "sources/absent.md",
        ] {
            assert!(q.enqueue(&[source[0].clone(), bad.into()]).is_err());
        }
        assert!(!p.root.join(SIDECAR).exists());
        q.enqueue(&source).unwrap();
        p.write("note.markdown", "edited");
        assert!(q.poll(true).unwrap().is_none());
        assert_eq!(q.status()["manual"], 0);
        assert_eq!(q.status()["review"][0]["reason"], "changed");
        q.enqueue(&source).unwrap();
        let old = q.poll(false).unwrap().unwrap();
        drop(q);

        let mut q = Queue::open(&p.home, &p.root, "project", "new-provider").unwrap();
        assert_eq!(q.status()["manual"], 0);
        assert!(q.poll(true).unwrap().is_none());
        q.enqueue(&source).unwrap();
        assert!(q.validate(&old.token).is_err());
        let job = q.poll(false).unwrap().unwrap();
        assert_eq!(job.content, "edited");
        q.complete(&job.token, job.state, vec![], 0, 0, vec![])
            .unwrap();
        assert_eq!(q.status()["progress"]["extracted"], 1);
        assert_eq!(q.status()["enabled"], false);
        p.write("note.markdown", "not authorized");
        assert!(q.poll(true).unwrap().is_none());
        drop(q);
        p.write(SIDECAR, "{}");
        assert!(p.open().enqueue(&source).is_err());
    }

    #[test]
    fn manual_failures_survive_other_selections_and_retry_only_approved_versions() {
        let p = Project::new();
        p.write("bad.md", "failed");
        p.write("Inbox/a.md", "other");
        let mut q = p.open();
        q.enqueue(&["sources/bad.md".into()]).unwrap();
        let job = q.poll(true).unwrap().unwrap();
        q.fail(&job.token, "context").unwrap();
        assert_eq!(q.status()["manual"], 0);
        assert_eq!(q.status()["retryable"], true);
        q.enqueue(&["sources/Inbox/a.md".into()]).unwrap();
        let other = q.poll(true).unwrap().unwrap();
        q.decline(&other.token).unwrap();
        assert_eq!(q.status()["progress"]["failed"], 1);
        q.retry().unwrap();
        assert_eq!(q.status()["manual"], 1);
        let retry = q.poll(true).unwrap().unwrap();
        assert_eq!(retry.path, job.path);
        q.fail(&retry.token, "failed").unwrap();
        assert_eq!(q.status()["manual"], 1);
        assert!(q.status()["progress"]["retry_at_ms"].is_number());
        p.write("bad.md", "new version");
        q.retry().unwrap();
        assert!(q.poll(false).unwrap().is_none());
        assert_eq!(q.status()["manual"], 0);
    }

    #[test]
    fn passive_status_never_requests_an_embedding_model() {
        let project = Project::new();
        for queue in [project.open(), project.enabled()] {
            let status = queue.status();
            assert!(status["progress"].get("model").is_none());
        }
    }

    #[test]
    fn recording_folder_does_not_require_model_or_enable_processing() {
        let p = Project::new();
        let capture_folder = || Queue::capture_folder(&p.home, &p.root, "project").unwrap();
        assert_eq!(capture_folder(), "Inbox");
        p.write("Inbox/test.md", "probe");
        let mut q = p.open();
        assert!(q.poll(true).unwrap().is_none());
        assert!(!p.home.exists());
        for invalid in [
            "/etc",
            "Inbox/../x",
            ".keystave",
            "Inbox\\outside",
            "a//b",
            "dist",
        ] {
            assert!(q.configure(false, invalid).is_err());
        }
        q.configure(false, "My Notes/每日").unwrap();
        assert_eq!(capture_folder(), "My Notes/每日");
        assert!(!p.root.join(SIDECAR).exists());
        assert!(q.poll(true).unwrap().is_none());
        assert!(Queue::open(&p.root, &p.root, "p", "m")
            .unwrap()
            .configure(true, "")
            .is_err());
    }

    #[test]
    fn queues_only_consented_markdown_and_survives_restart_with_single_lease() {
        let p = Project::new();
        p.write("Inbox/a.md", "old");
        p.write("Inbox/b.txt", "not Markdown");
        p.write("Inbox/.hidden.md", "hidden");
        p.write("Inbox/excluded.md", "excluded");
        p.write(".gitignore", "excluded.md\n");
        p.write("outside.md", "outside");
        #[cfg(unix)]
        std::os::unix::fs::symlink(p.root.join("outside.md"), p.root.join("Inbox/link.md"))
            .unwrap();
        let mut q = p.enabled();
        assert!(q.poll(true).unwrap().is_none());
        assert_eq!(q.status()["pending"], 1);
        p.write("Inbox/a.md", "revised source text");
        q.poll(true).unwrap();
        let job = start(&mut q);
        assert_eq!(job.content, "revised source text");
        assert_eq!(job.path, "sources/Inbox/a.md");
        drop(q);
        let mut q = p.open();
        assert!(q.poll(true).unwrap().is_none());
        assert!(q.validate("invalid").is_err());
        assert_eq!(q.validate(&job.token).unwrap().content, job.content);
        assert!(!fs::read_to_string(p.root.join(SIDECAR))
            .unwrap()
            .contains(&job.content));
        p.write("Inbox/a.md", "another edit");
        assert!(q.validate(&job.token).is_err());
        q.poll(true).unwrap();
        assert!(q.fail(&job.token, "failed").is_err());
        let new = start(&mut q);
        assert_eq!(new.content, "another edit");
        q.complete(&new.token, new.state, vec![], 2, 1, vec![])
            .unwrap();
        drop(q);
        let mut q = p.open();
        p.write("Inbox/a.md", "another edit");
        assert!(q.poll(true).unwrap().is_none());
        assert_eq!(q.status()["pending"], 0);
        assert_eq!(q.status()["last"]["edges"], 1);
        q.configure(true, "").unwrap();
        q.poll(true).unwrap();
        assert_eq!(start(&mut q).path, "sources/outside.md");
    }

    #[test]
    fn backoff_pause_lease_recovery_and_provider_changes_do_not_lose_work() {
        let p = Project::new();
        p.write("Inbox/source.md", "test");
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let job = start(&mut q);
        q.fail(&job.token, "failed").unwrap();
        drop(q);
        let mut q = p.open();
        assert!(q.poll(true).unwrap().is_none());
        assert_eq!(q.status()["review"][0]["reason"], "failed");
        let retry_at = q.status()["progress"]["retry_at_ms"].as_u64().unwrap();
        assert_eq!(Some(retry_at), q.progress.files[&job.path].due);
        q.retry().unwrap();
        assert!(q.status()["progress"].get("retry_at_ms").is_none());
        let retry = q.poll(false).unwrap().unwrap();
        assert_ne!(job.token, retry.token);
        q.progress.claim.as_mut().unwrap().until = 0;
        q.persist().unwrap();
        drop(q);
        let mut q = p.open();
        assert!(q.progress.claim.is_none());
        let new = q.poll(false).unwrap().unwrap();
        assert!(q.validate(&retry.token).is_err());
        drop(q);
        let mut q = Queue::open(&p.home, &p.root, "project", "new-provider").unwrap();
        assert_eq!(q.status()["reauthorize"], true);
        assert!(q.validate(&new.token).is_err());
        assert!(q.poll(true).unwrap().is_none());
        q.configure(true, "Inbox").unwrap();
        let job = q.poll(false).unwrap().unwrap();
        q.configure(false, "Inbox").unwrap();
        assert!(q.validate(&job.token).is_err());
        drop(q);
        assert!(!p.open().enabled());
    }

    #[test]
    fn long_note_survives_utf8_read_boundaries_and_an_old_size_block() {
        let p = Project::new();
        let path = "sources/Inbox/long.md";
        // One line, with multibyte characters crossing read boundaries and
        // the only non-whitespace text far beyond the former byte cutoff.
        let text = format!("{}{}结尾 🐋\r\n", " ".repeat(8191), "　".repeat(100_000));
        p.write("Inbox/long.md", &text);
        let mut q = p.enabled();
        q.progress
            .files
            .entry(path.into())
            .or_default()
            .block("large");
        q.persist().unwrap();
        drop(q);
        let mut q = p.open();
        assert_eq!(q.status()["review"], json!([]));
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 1);
        assert_eq!(q.status()["review"], json!([]));
        assert_eq!(q.progress.files[path].digest, digest(text.as_bytes()));
        let job = start(&mut q);
        assert_eq!(job.content, text);
        q.validate_for_relay(&job.token).unwrap();
        p.write("Inbox/long.md", &text.replace("结尾", "更正"));
        assert!(q.validate_for_relay(&job.token).is_err());
        assert!(q.validate(&job.token).is_err());
        q.poll(true).unwrap();
        assert!(q.renew(&job.token).is_err());
        let verified = start(&mut q);
        assert!(verified.content.ends_with("更正 🐋\r\n"));
        let mut reviews: Vec<_> = (0..35).map(|i| format!("#case-{i}")).collect();
        let explanation = "review ".repeat(80);
        reviews.insert(0, explanation.clone());
        q.complete(&verified.token, verified.state, reviews, 35, 0, vec![])
            .unwrap();
        let first = q.status();
        assert_eq!(first["review"].as_array().unwrap().len(), 20);
        assert_eq!(first["review_total"], 36);
        assert_eq!(first["review"][0]["reason"], explanation);
        let last = q.status_page(None, usize::MAX).unwrap();
        assert_eq!(last["review_page"], 1);
        assert_eq!(last["review"].as_array().unwrap().len(), 16);
        assert_eq!(last["review"][15]["reason"], "#case-34");
    }

    #[test]
    fn streamed_scans_reject_invalid_utf8_and_whitespace_without_queuing() {
        let p = Project::new();
        let mut q = p.enabled();
        p.write("Inbox/blank.md", &"　\t\r\n".repeat(20_000));
        let mut bytes = vec![b'a'; 8192 * 10 - 1];
        bytes.push(0xf0);
        fs::write(p.root.join("Inbox/incomplete.md"), &bytes).unwrap();
        bytes.push(0x00);
        fs::write(p.root.join("Inbox/invalid.md"), bytes).unwrap();
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 0);
        let status = q.status();
        assert_eq!(status["progress"]["skipped"], 3);
        assert_eq!(status["progress"]["failed"], 0);
        assert_eq!(status["progress"]["nodes"], 0);
        assert_eq!(status["review"][0]["reason"], "empty");
        assert_eq!(status["review"][1]["reason"], "unreadable");
        assert_eq!(status["review"][2]["reason"], "unreadable");
        p.write("Inbox/incomplete.md", "修复");
        q.poll(true).unwrap();
        assert_eq!(start(&mut q).content, "修复");
    }

    #[test]
    fn deterministic_rejection_waits_for_retry_or_source_change_across_restart() {
        let p = Project::new();
        p.write("Inbox/a.md", "source text");
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let job = start(&mut q);
        q.fail(&job.token, "context").unwrap();
        drop(q);
        let mut q = p.open();
        // Even a forced content rescan cannot trigger the same rejection.
        p.write("Inbox/a.md", "source text");
        assert!(q.poll(true).unwrap().is_none());
        assert_eq!(q.status()["pending"], 0);
        assert_eq!(q.status()["retryable"], true);
        assert_eq!(q.status()["review"][0]["reason"], "context");
        assert!(q.status()["review"][0]["id"].is_null());
        for reason in ["output", "size", "rejected", "invalid"] {
            q.retry().unwrap();
            let retry = q.poll(false).unwrap().unwrap();
            assert_eq!(retry.content, job.content);
            q.fail(&retry.token, reason).unwrap();
            assert_eq!(q.status()["pending"], 0);
            assert_eq!(q.status()["review"][0]["reason"], reason);
        }
        p.write("Inbox/a.md", "changed");
        q.poll(true).unwrap();
        assert_eq!(q.status()["review"], json!([]));
        assert_eq!(q.status()["retryable"], false);
        let job = start(&mut q);
        assert_eq!(job.content, "changed");
        q.fail(&job.token, "timeout").unwrap();
        assert_eq!(q.status()["pending"], 1);
        assert_eq!(q.status()["review"][0]["reason"], "timeout");
        assert!(q.poll(true).unwrap().is_none());
    }

    #[test]
    fn renewal_extends_only_the_active_lease_and_never_revives_expired_jobs() {
        let p = Project::new();
        p.write("Inbox/source.md", "hello");
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let job = start(&mut q);
        let old_deadline = now_ms() + 10_000;
        q.progress.claim.as_mut().unwrap().until = old_deadline;
        q.renew(&job.token).unwrap();
        drop(q);
        let mut q = p.open();
        assert!(q.progress.claim.as_ref().unwrap().until > old_deadline);
        q.progress.claim.as_mut().unwrap().until = 0;
        assert!(q.renew(&job.token).is_err());
        let next = q.poll(false).unwrap().unwrap();
        assert!(q.renew(&job.token).is_err());
        q.renew(&next.token).unwrap();
        q.configure(false, "Inbox").unwrap();
        assert!(q.renew(&next.token).is_err());
    }

    #[test]
    fn overlap_notice_dismisses_only_the_hints_and_keeps_the_nomination() {
        let p = Project::new();
        p.write("Inbox/a.md", "first");
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let job = start(&mut q);
        let task = q.progress.files.get_mut(&job.path).unwrap();
        task.junctions.insert(("a".into(), "b".into()));
        task.junctions.insert(("a".into(), "c".into()));
        task.independent_reviews.insert("c".into());
        q.complete(
            &job.token,
            job.state,
            vec!["#a".into(), "#b".into(), "#c".into()],
            1,
            0,
            vec![],
        )
        .unwrap();
        let page = q.status();
        assert_eq!(page["review_total"], 2);
        assert_eq!(page["review"][0]["reason"], "overlap");
        let token = page["review"][0]["id"].as_str().unwrap();
        q.acknowledge(token).unwrap();
        assert!(q.acknowledge(token).is_err());
        assert_eq!(q.status()["review"][0]["reason"], "#c");
        assert_eq!(q.progress.files[&job.path].junctions.len(), 2);
    }

    #[test]
    fn excerpts_only_use_visible_note_citations_and_bound_long_lines() {
        let p = Project::new();
        p.write(
            "Inbox/a b.md",
            &format!("hidden\r\n示例\r\n{}", "文".repeat(4096)),
        );
        let a = "sources/Inbox/a b.md#L2";
        let b = "sources/Inbox/a b.md#L3";
        let q = p.open();
        let excerpt = |a, b| q.passage(a, b, &BTreeMap::new());
        assert_eq!(excerpt(a, false).unwrap(), "示例");
        assert_eq!(excerpt(b, false).unwrap(), format!("{}…", "文".repeat(180)));
        assert_eq!(excerpt(b, true).unwrap(), "文".repeat(4096));
        assert!(excerpt("cases/a.md#L1", true).is_none());
        p.write("Inbox/a b.md", &"文".repeat(4097));
        assert!(excerpt("sources/Inbox/a b.md#L1", true).is_none());
    }

    #[test]
    fn reviewed_findings_stay_closed_but_never_suppress_new_evidence() {
        let p = Project::new();
        p.write("Inbox/a.md", "first");
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let job = start(&mut q);
        q.complete(&job.token, job.state, vec!["check".into()], 1, 0, vec![])
            .unwrap();
        let id = q.status()["review"][0]["id"].as_str().unwrap().to_owned();
        q.acknowledge(&id).unwrap();
        drop(q);
        let mut q = p.open();
        assert_eq!(q.status()["review"], json!([]));
        p.write("Inbox/a.md", "second revision");
        q.poll(true).unwrap();
        let job = start(&mut q);
        q.complete(&job.token, job.state, vec!["check".into()], 1, 0, vec![])
            .unwrap();
        assert!(q.acknowledge(&id).is_err());
        assert_eq!(q.status()["review"][0]["reason"], "check");
    }

    #[test]
    fn deleted_notes_are_reviewed_and_unambiguous_moves_reuse_verified_state() {
        let p = Project::new();
        p.write("Inbox/n.md", "sample");
        let mut q = p.enabled();
        q.poll(true).unwrap();
        let job = start(&mut q);
        q.complete(&job.token, job.state, vec![], 1, 0, vec![])
            .unwrap();
        fs::create_dir(p.root.join("Inbox/new")).unwrap();
        fs::rename(p.root.join("Inbox/n.md"), p.root.join("Inbox/new/n.md")).unwrap();
        q.poll(true).unwrap();
        assert_eq!(q.status()["review"], json!([]));
        let moved = start(&mut q);
        assert_eq!(moved.path, "sources/Inbox/new/n.md");
        assert_eq!(q.progress.files[&moved.path].completed, digest(b"sample"));
        q.complete(&moved.token, moved.state, vec![], 1, 0, vec![])
            .unwrap();
        fs::remove_file(p.root.join("Inbox/new/n.md")).unwrap();
        q.poll(true).unwrap();
        assert_eq!(q.status()["review"][0]["reason"], "missing");
        p.write("Inbox/a.md", "sample");
        p.write("Inbox/b.md", "sample");
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 0);
        assert_eq!(q.status()["review"][0]["reason"], "ambiguous");
        fs::remove_file(p.root.join("Inbox/a.md")).unwrap();
        q.poll(true).unwrap();
        assert_eq!(start(&mut q).path, "sources/Inbox/b.md");
    }

    #[test]
    fn project_files_cannot_grant_or_forge_organizer_permissions() {
        let p = Project::new();
        p.write("Inbox/a.md", "sample");
        p.write(SIDECAR, r#"{"enabled":true,"folder":""}"#);
        let mut q = p.open();
        assert!(q.poll(true).unwrap().is_none());
        q.configure(true, "Inbox").unwrap();
        q.poll(true).unwrap();
        let job = start(&mut q);
        drop(q);
        assert!(!Queue::open(&p.home, &p.root, "unrelated", "provider")
            .unwrap()
            .enabled());
        p.write(SIDECAR, "{}");
        let mut q = p.open();
        assert_eq!(q.status()["reauthorize"], true);
        assert!(q.poll(true).unwrap().is_none());
        assert!(q.validate(&job.token).is_err());
        q.configure(true, "Inbox").unwrap();
        assert!(q.validate(&job.token).is_err());
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 1);
    }

    #[test]
    fn exact_folder_and_ignore_changes_are_checked_again_before_transmitting() {
        let p = Project::new();
        let mut q = p.open();
        fs::create_dir_all(p.root.join("sources")).unwrap();
        p.write("outside.md", "not selected");
        p.write("sources/in.md", "selected");
        p.write("sources/a#b.md", "cannot cite");
        assert!(q.configure(true, "bad#folder").is_err());
        assert!(q.configure(true, "bad\"folder").is_err());
        q.configure(true, "sources").unwrap();
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 1);
        assert_eq!(q.status()["review"][0]["reason"], "unreadable");
        let job = start(&mut q);
        assert_eq!(job.path, "sources/sources/in.md");
        let pair = [job.path.as_str(), "sources/outside.md"];
        assert!(Vault::sources_visible(&p.root, pair).unwrap());
        p.write("sources/.hidden.md", "hidden");
        assert!(!Vault::sources_visible(&p.root, ["sources/sources/.hidden.md"]).unwrap());
        p.write("sources/.gitignore", "in.md\n");
        assert!(!Vault::sources_visible(&p.root, pair).unwrap());
        assert!(Vault::sources_visible(&p.root, ["sources/outside.md"]).unwrap());
        p.write("sources/.gitignore", "!in.md\n");
        assert!(Vault::sources_visible(&p.root, pair).unwrap());
        p.write(".gitignore", "sources/\n");
        assert!(q.validate(&job.token).is_err());
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 0);
    }

    #[test]
    fn idle_scans_do_not_rewrite_progress_and_relocation_requires_consent() {
        let p = Project::new();
        let mut q = p.enabled();
        p.write("Inbox/n.md", "title");
        q.poll(true).unwrap();
        let job = start(&mut q);
        q.complete(&job.token, job.state, vec![], 1, 0, vec![])
            .unwrap();
        let files = [p.root.join(SIDECAR), q.grant_path.clone()];
        drop(q);
        for path in &files {
            OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_secs(1234))
                .unwrap();
        }
        let modified = || {
            files
                .each_ref()
                .map(|path| path.metadata().unwrap().modified().unwrap())
        };
        let before = modified();
        assert!(p.open().poll(true).unwrap().is_none());
        assert_eq!(modified(), before);

        let relocated = p.root.with_file_name("relocated");
        fs::rename(&p.root, &relocated).unwrap();
        let mut q = Queue::open(&p.home, &relocated, "project", "provider").unwrap();
        assert!(!q.enabled());
        assert!(q.poll(true).unwrap().is_none());
    }

    #[test]
    fn a_new_checkpoint_expires_a_history_check_at_the_same_project_revision() -> Result<()> {
        let p = Project::new();
        let mut vault = Vault::init_bare(&p.root)?;
        let mut q = p.enabled();
        p.write("Inbox/stop.md", "保护停机。");
        q.poll(true)?;
        let job = start(&mut q);
        let result = vault.apply_organizer(
            &job.path,
            &job.content,
            &job.state,
            serde_json::from_value(json!({"nodes":[
                {"key":"stop","kind":"fact","content":"保护停机","line_start":1,"line_end":1}
            ]}))?,
        )?;
        // A failed history check can already be cached for these exact
        // files and graph. Only the authenticated extraction changes.
        q.refresh_reviews(&mut vault)?;
        let revision = vault.db().project_revision()?;
        assert_eq!(
            q.progress.reviews.checked,
            Some((revision.graph, revision.files))
        );
        assert!(!result.state.has_deferred_reports());
        q.complete(&job.token, result.state, vec![], 1, 0, vec![])?;
        assert!(q.progress.reviews.checked.is_none());
        drop(q);
        let mut next = p.open();
        assert!(next.progress.reviews.checked.is_none());
        next.refresh_reviews(&mut vault)?;
        assert_eq!(
            next.progress.reviews.checked,
            Some((revision.graph, revision.files))
        );
        Ok(())
    }

    #[test]
    fn partial_holds_preserve_verified_hints_and_nominations_alongside_new_points() {
        let p = Project::new();
        let mut vault = Vault::init_bare(&p.root).unwrap();
        let mut q = p.enabled();
        let path = "sources/Inbox/pump.md";
        let apply = |vault: &mut Vault, q: &mut Queue, text: &str, mut input: Value| {
            p.write("Inbox/pump.md", text);
            q.poll(true).unwrap();
            let job = start(q);
            let hints = Queue::take_concepts(&mut input).unwrap();
            let mut result = vault
                .apply_organizer(
                    path,
                    text,
                    &job.state,
                    serde_json::from_value(input).unwrap(),
                )
                .unwrap();
            q.record_evidence(vault, &job.token, &mut result, hints)
                .unwrap();
            q.complete(
                &job.token,
                result.state,
                result.review,
                result.node_ids.len(),
                result.edges,
                result.topics,
            )
            .unwrap();
            result.aliases
        };
        let mut proposal = json!({"nodes":[
            {"key":"pressure", "kind":"fact", "content":"Low pressure", "line_start":1, "line_end":1},
            {"key":"stop", "kind":"fact", "content":"Shutdown", "line_start":1, "line_end":1,
             "edges":[{"relation":"causes","target":"pressure"}], "concepts":["pump"]}
        ]});
        let note = "Low pressure triggered a shutdown.";
        let ids = apply(&mut vault, &mut q, note, proposal.clone());
        let previous = (ids["stop"].clone(), "external".into());
        q.progress
            .files
            .get_mut(path)
            .unwrap()
            .candidates
            .insert(previous.clone());
        proposal["nodes"][1]["edges"][0]["relation"] = json!("links");
        proposal["nodes"][1]["concepts"] = json!(["discarded"]);
        proposal["nodes"].as_array_mut().unwrap().push(json!(
            {"key":"event", "kind":"fact", "content":"Meeting today", "line_start":2, "line_end":2,
             "concepts":["meeting"]}
        ));
        let updated = apply(
            &mut vault,
            &mut q,
            &format!("{note}\nMeeting today."),
            proposal,
        );
        let task = &q.progress.files[path];
        assert_eq!(task.supported.as_ref().unwrap().len(), 3);
        assert!(task.candidates.contains(&previous));
        assert_eq!(task.concepts[&ids["stop"]], ["pump"]);
        assert_eq!(task.concepts[&updated["event"]], ["meeting"]);
    }

    #[test]
    fn real_organizer_state_survives_moves_and_protects_manually_edited_graph() {
        let p = Project::new();
        let mut vault = Vault::init_bare(&p.root).unwrap();
        let apply = |vault: &mut Vault, q: &mut Queue, job: Job| {
            let proposal = serde_json::from_value(json!({"nodes": [{
                "key": "a", "kind": "fact", "content": "Last bus at nine",
                "line_start": 1, "line_end": 1,
            }]}))
            .unwrap();
            let mut result = vault
                .apply_organizer(&job.path, &job.content, &job.state, proposal)
                .unwrap();
            let hints = BTreeMap::from([("a".into(), vec!["last bus".into()])]);
            q.record_evidence(vault, &job.token, &mut result, hints)
                .unwrap();
            q.complete(
                &job.token,
                result.state,
                result.review,
                result.node_ids.len(),
                result.edges,
                result.topics,
            )
            .unwrap();
            result.node_ids
        };
        let mut q = p.enabled();
        p.write("Inbox/n.md", "The last bus leaves at nine.");
        q.poll(true).unwrap();
        let job = start(&mut q);
        let ids = apply(&mut vault, &mut q, job);
        assert_eq!(ids.len(), 1);
        drop(q);
        fs::create_dir(p.root.join("Inbox/renamed")).unwrap();
        fs::rename(p.root.join("Inbox/n.md"), p.root.join("Inbox/renamed/n.md")).unwrap();
        let mut q = p.open();
        q.poll(true).unwrap();
        p.write(".gitignore", "Inbox/renamed/\n");
        q.poll(true).unwrap();
        assert_eq!(q.status()["pending"], 0);
        p.write(".gitignore", "");
        q.poll(true).unwrap();
        let job = start(&mut q);
        assert_eq!(job.state.node_ids(), ids);
        assert_eq!(apply(&mut vault, &mut q, job), ids);
        let graph = p.root.join(".keystave/cases/organized-notes.md");
        let raw = fs::read_to_string(&graph).unwrap();
        assert!(raw.contains("sources/Inbox/renamed/n.md#L1"));
        let edited = raw.replace("Last bus at nine", "Manual correction");
        fs::write(&graph, &edited).unwrap();
        p.write("Inbox/renamed/n.md", "The last bus now leaves at eight.");
        q.poll(true).unwrap();
        let job = start(&mut q);
        assert!(apply(&mut vault, &mut q, job).is_empty());
        assert_eq!(fs::read_to_string(graph).unwrap(), edited);
        assert_eq!(q.status()["review"][0]["reason"], ids[0]);
        let task = &q.progress.files["sources/Inbox/renamed/n.md"];
        assert!(task.supported.as_ref().unwrap().contains(&ids[0]));
        assert_eq!(task.concepts[&ids[0]], ["last bus"]);
        assert!(q.link_inputs().is_empty());
    }
}
