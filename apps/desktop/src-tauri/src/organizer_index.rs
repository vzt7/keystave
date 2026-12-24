//! CPU-only embedding of in-scope organizer points. No network, user-supplied
//! model paths, raw source reads, controller locks or provider credentials.
use anyhow::{ensure, Result};
use keystave_core::{semantic::index_organizer_points, vault::OrganizerContextNode};
use ort::{
    session::{InMemorySession, Session},
    value::Tensor,
};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};
mod unigram;
use unigram::Tokenizer;

pub(crate) const MODEL: &str = "minilm-l12-v2-w4a8-mean-v1";
const WIDTH: usize = 384;
// MiniLM's sentence window includes the two boundary tokens. Cover every
// token, including long CJK notes, rather than truncating the input.
const WINDOW: usize = 126;
const OVERLAP: usize = 12;
const WEIGHTS: &[u8] = include_bytes!("../../../../assets/organizer/minilm.ort");

struct Encoder {
    tokenizer: Tokenizer,
    session: InMemorySession<'static>,
}

impl Encoder {
    fn load() -> Result<Self> {
        let tokenizer = Tokenizer::load()?;
        let session = Session::builder()?
            .with_intra_threads(2)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_intra_op_spinning(false)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .commit_from_memory_directly(WEIGHTS)?;
        Ok(Self { tokenizer, session })
    }

    fn encode(&mut self, text: &str, stop: &AtomicBool) -> Result<Vec<f32>> {
        let ids = self.tokenizer.encode(text);
        let mut tokens = ids.as_slice();
        let mut sum = vec![0f32; WIDTH];
        loop {
            ensure!(!stop.load(Ordering::Relaxed), "Index cancelled");
            let len = WINDOW.min(tokens.len());
            let mut ids = Vec::with_capacity(len + 2);
            ids.push(0i64);
            ids.extend(tokens[..len].iter().copied().map(i64::from));
            ids.push(2);
            let shape = [1, ids.len()];
            let outputs = self.session.run(ort::inputs![
                "input_ids" => Tensor::from_array((shape,ids))?,
                "attention_mask" => Tensor::from_array((shape,vec![1i64;len+2]))?,
                "token_type_ids" => Tensor::from_array((shape,vec![0i64;len+2]))?,
            ])?;
            let (_, data) = outputs[0].try_extract_tensor::<f32>()?;
            ensure!(
                data.len() == (len + 2) * WIDTH,
                "Invalid local model output"
            );
            // Mean pooling followed by L2 normalization in the shared cache.
            for token in data.as_chunks::<WIDTH>().0 {
                for (v, component) in sum.iter_mut().zip(token) {
                    *v += component;
                }
            }
            if len == tokens.len() {
                break;
            }
            tokens = &tokens[len - OVERLAP..];
        }
        Ok(sum)
    }
}

#[test]
fn long_points_include_the_tail_and_honor_cancellation() {
    let mut encoder = Encoder::load().unwrap();
    let stop = AtomicBool::new(false);
    let prefix = "次日补货 stock level low. ".repeat(35);
    let v = encoder.encode(&prefix, &stop).unwrap();
    let w = encoder
        .encode(
            &(prefix + &"列车停运 Last train cancelled.".repeat(20)),
            &stop,
        )
        .unwrap();
    let dot = |x: &[f32], y: &[f32]| x.iter().zip(y).map(|(a, b)| a * b).sum::<f32>();
    assert!(dot(&v, &w) / (dot(&v, &v) * dot(&w, &w)).sqrt() < 0.995);
    stop.store(true, Ordering::Release);
    assert!(encoder.encode("stop", &stop).is_err());
}

type Rows = HashMap<String, Vec<f32>>;

#[derive(Default)]
struct Progress {
    stop: AtomicBool,
    done: AtomicUsize,
}
struct Job {
    started: Instant,
    key: String,
    state: Arc<Progress>,
    handle: JoinHandle<Result<Rows>>,
}

#[derive(Default)]
pub(crate) struct LocalIndex(Mutex<Option<Job>>);

pub(crate) enum IndexStatus {
    Pending(String, usize),
    Ready(Rows),
    Failed,
}

impl LocalIndex {
    pub(crate) fn cancel(&self) {
        if let Some(job) = self.0.lock().unwrap_or_else(|e| e.into_inner()).take() {
            job.state.stop.store(true, Ordering::Release);
        }
    }

    /// Let a partial first batch pick up nearby semantic results. A slow or
    /// stuck worker must never prevent the independent keyword pass.
    pub(crate) fn coalescing(&self, key: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|job| job.key == key && job.started.elapsed() < Duration::from_secs(1))
    }

    pub(crate) fn pending(&self, key: &str) -> Option<usize> {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let job = slot.as_ref()?;
        (job.key == key && !job.handle.is_finished())
            .then(|| job.state.done.load(Ordering::Relaxed))
    }

    pub(crate) fn request(&self, root: &Path, nodes: &[OrganizerContextNode]) -> IndexStatus {
        let mut hash = blake3::Hasher::new();
        hash.update(root.as_os_str().as_encoded_bytes());
        let mut inputs: Vec<_> = nodes.iter().filter(|n| n.owned).collect();
        if inputs.is_empty() {
            self.cancel();
            return IndexStatus::Ready(Rows::new());
        }
        inputs.sort_unstable_by_key(|n| &n.id);
        for n in &inputs {
            hash.update(blake3::hash(n.id.as_bytes()).as_bytes());
            hash.update(blake3::hash(n.content.as_bytes()).as_bytes());
        }
        let key = format!("{MODEL}:{}", hash.finalize().to_hex());
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = slot.take() {
            if job.key == key {
                if !job.handle.is_finished() {
                    let done = job.state.done.load(Ordering::Relaxed);
                    *slot = Some(job);
                    return IndexStatus::Pending(key, done);
                }
                return match job.handle.join() {
                    Ok(Ok(rows)) => IndexStatus::Ready(rows),
                    _ => IndexStatus::Failed,
                };
            }
            job.state.stop.store(true, Ordering::Release);
        }
        let state = Arc::new(Progress::default());
        let progress = state.clone();
        let root = root.to_owned();
        let bodies = inputs
            .into_iter()
            .map(|n| (n.id.clone(), n.content.clone()))
            .collect();
        let Ok(handle) = std::thread::Builder::new()
            .name("organizer-index".into())
            .spawn(move || {
                // Construct only on the first cache miss. Drop runtime and tokenizer
                // as soon as this batch of changes is complete, including cancellation.
                // Never let two in-flight edits allocate two complete runtimes.
                static CPU: Mutex<()> = Mutex::new(());
                let _worker = CPU.lock().unwrap_or_else(|e| e.into_inner());
                let mut model = None;
                index_organizer_points(
                    &root,
                    MODEL,
                    WIDTH,
                    bodies,
                    |text| {
                        if model.is_none() {
                            model = Some(Encoder::load()?);
                        }
                        model.as_mut().unwrap().encode(text, &progress.stop)
                    },
                    |done| {
                        progress.done.fetch_max(done, Ordering::Relaxed);
                        !progress.stop.load(Ordering::Acquire)
                    },
                )
            })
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
