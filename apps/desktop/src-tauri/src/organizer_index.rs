//! Desktop scheduling for independent, scope-bound point matching.
use anyhow::Result;
pub(crate) use keystave_core::embedding::{points::Rows, MODEL};
use keystave_core::{
    embedding::{
        points::{index_points, Progress},
        Download,
    },
    vault::OrganizerContextNode,
};
use std::{
    path::Path,
    sync::{atomic::Ordering, Arc, Mutex},
    thread::JoinHandle,
    time::{Duration, Instant},
};
struct Job {
    started: Instant,
    key: String,
    state: Arc<Progress>,
    handle: JoinHandle<Result<Rows>>,
}

#[derive(Default)]
pub(crate) struct LocalIndex {
    job: Mutex<Option<Job>>,
    pub(crate) download: Download,
}

pub(crate) enum IndexStatus {
    Pending(String, usize),
    Ready(Rows),
    NeedsModel,
    Failed,
}

impl LocalIndex {
    pub(crate) fn cancel(&self) {
        self.download.cancel();
        self.cancel_index();
    }

    pub(crate) fn cancel_index(&self) {
        if let Some(job) = self.job.lock().unwrap_or_else(|e| e.into_inner()).take() {
            job.state.stop.store(true, Ordering::Release);
        }
    }

    /// Let a partial first batch pick up nearby semantic results. A slow or
    /// stuck worker must never prevent the independent keyword pass.
    pub(crate) fn coalescing(&self, key: &str) -> bool {
        self.job
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|job| job.key == key && job.started.elapsed() < Duration::from_secs(1))
    }

    pub(crate) fn pending(&self, key: &str) -> Option<usize> {
        let slot = self.job.lock().unwrap_or_else(|e| e.into_inner());
        let job = slot.as_ref()?;
        (job.key == key && !job.handle.is_finished())
            .then(|| job.state.done.load(Ordering::Relaxed))
    }

    pub(crate) fn request(
        &self,
        home: &Path,
        root: &Path,
        nodes: &[OrganizerContextNode],
    ) -> IndexStatus {
        let mut hash = blake3::Hasher::new();
        hash.update(root.as_os_str().as_encoded_bytes());
        let mut inputs: Vec<_> = nodes.iter().filter(|n| n.owned).collect();
        if inputs.is_empty() {
            self.cancel_index();
            return IndexStatus::Ready(Rows::default());
        }
        inputs.sort_unstable_by_key(|n| &n.id);
        for n in &inputs {
            hash.update(blake3::hash(n.id.as_bytes()).as_bytes());
            hash.update(blake3::hash(n.content.as_bytes()).as_bytes());
        }
        let key = format!("{MODEL}:{}", hash.finalize().to_hex());
        let mut slot = self.job.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = slot.take() {
            if job.key == key {
                if !job.handle.is_finished() {
                    let done = job.state.done.load(Ordering::Relaxed);
                    *slot = Some(job);
                    return IndexStatus::Pending(key, done);
                }
                return match job.handle.join() {
                    Ok(Ok(rows)) => IndexStatus::Ready(rows),
                    _ if job.state.needs_model.load(Ordering::Acquire) => IndexStatus::NeedsModel,
                    _ => IndexStatus::Failed,
                };
            }
            job.state.stop.store(true, Ordering::Release);
        }
        let state = Arc::new(Progress::default());
        let progress = state.clone();
        let home = home.to_owned();
        let root = root.to_owned();
        let long: Vec<_> = inputs
            .iter()
            .filter(|n| n.needs_summary())
            .map(|n| (n.id.clone(), n.content.clone()))
            .collect();
        let bodies = inputs
            .into_iter()
            .map(|n| (n.id.clone(), n.content.clone()))
            .collect();
        let Ok(handle) = std::thread::Builder::new()
            .name("organizer-index".into())
            .spawn(move || index_points(&home, &root, bodies, long, &progress))
        else {
            return IndexStatus::Failed;
        };
        *slot = Some(Job {
            started: Instant::now(),
            key: key.clone(),
            state,
            handle,
        });
        IndexStatus::Pending(key, 0)
    }
}
