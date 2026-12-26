//! CPU-only embedding of in-scope points. Both builds use the same pinned
//! model and vector cache identity. No provider credentials or raw notes.
use anyhow::{ensure, Result};
use keystave_core::{semantic::index_organizer_points, vault::OrganizerContextNode};
use ort::{
    session::{InMemorySession, Session},
    value::Tensor,
};
use std::{
    collections::HashMap,
    ops::Range,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};
#[cfg(not(feature = "bundled-model"))]
mod assets;
#[cfg(feature = "bundled-model")]
mod bundled;
#[cfg(feature = "bundled-model")]
use bundled as assets;
mod calibration;
#[cfg(not(feature = "bundled-model"))]
mod download;
#[cfg(not(feature = "bundled-model"))]
mod repack;
mod unigram;
use unigram::Tokenizer;

pub(crate) const MODEL: &str = "e5-small-w4a8-win-v1";
const WIDTH: usize = 384;
// `multilingual-e5-small` supports up to 512 position embeddings including
// `<s>`, the symmetric `"query:"` prefix tokens, and `</s>`. Long points emit
// overlapping windows stored together for max-sim matching without tail dilution.
const MAX_SEQ: usize = 512;
const OVERLAP: usize = 48;

fn windows(tokens: usize, prefix: usize) -> impl Iterator<Item = Range<usize>> {
    let cap = MAX_SEQ.saturating_sub(2 + prefix).max(1);
    let overlap = OVERLAP.min(cap - 1);
    std::iter::successors(Some(0..cap.min(tokens)), move |range| {
        (range.end < tokens).then(|| {
            let start = range.end - overlap;
            start..tokens.min(start + cap)
        })
    })
}

/// Recover the exact body windows even for a warm cache, without running
/// inference or putting raw text into the organizer's persistent queue.
fn window_spans(tokenizer: &Tokenizer<'_>, text: &str) -> Vec<Range<usize>> {
    let offsets = tokenizer.boundaries(text);
    windows(offsets.len() - 1, tokenizer.encode("query:").len())
        .map(|range| offsets[range.start]..offsets[range.end])
        .collect()
}

// A batch borrows the same slices whether they live in the executable or
// in verified buffers owned by the worker.
struct Assets<T = Vec<u8>> {
    weights: T,
    vocab: T,
    normalization: T,
}

struct Encoder<'a> {
    tokenizer: Tokenizer<'a>,
    prefix_ids: Vec<u32>,
    session: InMemorySession<'a>,
}

fn normalize_l2(vec: &mut [f32]) -> bool {
    let norm = vec
        .iter()
        .map(|&v| f64::from(v) * f64::from(v))
        .sum::<f64>()
        .sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return false;
    }
    for v in vec.iter_mut() {
        *v = (f64::from(*v) / norm) as f32;
    }
    true
}

/// Apply static isotropic calibration (cone centering + rank-1 language-axis
/// removal) to a unit E5 window embedding. Falls back to the raw unit vector
/// only if an input happens to collapse onto the cone center.
fn calibrate_e5_window(unit: &[f32]) -> Vec<f32> {
    let mut centered = Vec::with_capacity(WIDTH);
    for ((&v, &mu), _) in unit
        .iter()
        .zip(&calibration::CONE_MEAN)
        .zip(&calibration::LANG_AXIS)
    {
        centered.push(v - mu);
    }
    let proj: f32 = centered
        .iter()
        .zip(&calibration::LANG_AXIS)
        .map(|(&v, &axis)| v * axis)
        .sum();
    for (v, &axis) in centered.iter_mut().zip(&calibration::LANG_AXIS) {
        *v -= proj * axis;
    }
    if normalize_l2(&mut centered) {
        centered
    } else {
        unit.to_vec()
    }
}

impl<'a> Encoder<'a> {
    fn tokenizer(data: &'a Assets<impl AsRef<[u8]>>) -> Result<Tokenizer<'a>> {
        Tokenizer::load(data.vocab.as_ref(), data.normalization.as_ref())
    }

    fn load(data: &'a Assets<impl AsRef<[u8]>>) -> Result<Self> {
        let tokenizer = Self::tokenizer(data)?;
        let prefix_ids = tokenizer.encode("query:");
        let session = Session::builder()?
            .with_intra_threads(2)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_intra_op_spinning(false)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .commit_from_memory_directly(data.weights.as_ref())?;
        Ok(Self {
            tokenizer,
            prefix_ids,
            session,
        })
    }

    fn encode(&mut self, text: &str, stop: &AtomicBool) -> Result<Vec<Vec<f32>>> {
        let ids = self.tokenizer.encode(text);
        let mut results = Vec::new();
        for range in windows(ids.len(), self.prefix_ids.len()) {
            ensure!(!stop.load(Ordering::Relaxed), "Index cancelled");
            let seq_len = 2 + self.prefix_ids.len() + range.len();
            let mut input = Vec::with_capacity(seq_len);
            input.push(0i64);
            input.extend(self.prefix_ids.iter().copied().map(i64::from));
            input.extend(ids[range].iter().copied().map(i64::from));
            input.push(2);
            let shape = [1, seq_len];
            let outputs = self.session.run(ort::inputs![
                "input_ids" => Tensor::from_array((shape, input))?,
                "attention_mask" => Tensor::from_array((shape, vec![1i64; seq_len]))?,
                "token_type_ids" => Tensor::from_array((shape, vec![0i64; seq_len]))?,
            ])?;
            let (_, data) = outputs[0].try_extract_tensor::<f32>()?;
            ensure!(data.len() == seq_len * WIDTH, "Invalid local model output");
            // Mean pooling per window, L2 normalization, then static isotropic calibration.
            let mut mean = vec![0f32; WIDTH];
            for token in data.as_chunks::<WIDTH>().0 {
                for (v, &component) in mean.iter_mut().zip(token) {
                    *v += component;
                }
            }
            let inv = 1.0 / (seq_len as f32);
            for v in &mut mean {
                *v *= inv;
            }
            ensure!(normalize_l2(&mut mean), "Zero-norm local model output");
            results.push(calibrate_e5_window(&mean));
        }
        Ok(results)
    }
}

#[cfg(all(test, feature = "bundled-model"))]
fn test_assets() -> Assets<&'static [u8]> {
    assets::BUNDLED
}

#[cfg(all(test, not(feature = "bundled-model")))]
fn test_assets() -> Assets {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../assets/organizer");
    Assets {
        weights: std::fs::read(dir.join("e5-small.ort")).unwrap(),
        vocab: std::fs::read(dir.join("unigram.bin")).unwrap(),
        normalization: std::fs::read(dir.join("normalizer.bin")).unwrap(),
    }
}

#[test]
fn long_points_emit_multi_window_vectors_and_preserve_tail_and_cross_lingual_recall() {
    let data = test_assets();
    let mut encoder = Encoder::load(&data).unwrap();
    let stop = AtomicBool::new(false);
    let prefix = "次日补货 stock level low. ".repeat(120);
    let prefix_wins = encoder.encode(&prefix, &stop).unwrap();
    let tail_phrase = "列车停运 Last train cancelled.";
    let combined = format!("{prefix}{}", tail_phrase.repeat(30));
    let combined_wins = encoder.encode(&combined, &stop).unwrap();
    let spans = window_spans(&encoder.tokenizer, &combined);
    assert_eq!(spans.len(), combined_wins.len());
    assert!(combined[spans.last().unwrap().clone()].ends_with(tail_phrase));
    assert!(spans.windows(2).all(|s| s[1].start < s[0].end));
    let query_wins = encoder.encode(tail_phrase, &stop).unwrap();
    assert!(
        combined_wins.len() > 1,
        "long >512-token point must emit multiple windows"
    );
    let max_sim = |a: &[Vec<f32>], b: &[Vec<f32>]| {
        a.iter()
            .flat_map(|x| {
                b.iter()
                    .map(|y| x.iter().zip(y).map(|(l, r)| l * r).sum::<f32>())
            })
            .fold(f32::NEG_INFINITY, f32::max)
    };
    assert!(
        max_sim(&combined_wins, &query_wins) > max_sim(&prefix_wins, &query_wins) + 0.15,
        "tail window must match tail query cleanly without prefix dilution"
    );

    // Cross-lingual T1.10 sanity check: translation outscores unrelated same-language note.
    let zh_rail = encoder.encode("轻轨每晚十一点后停止运行。", &stop).unwrap();
    let en_rail = encoder
        .encode("Light rail service ends at eleven every night.", &stop)
        .unwrap();
    let zh_unrel = encoder
        .encode("夜班护士抽签选出本周值日生。", &stop)
        .unwrap();
    assert!(
        max_sim(&zh_rail, &en_rail) > max_sim(&zh_rail, &zh_unrel) + 0.15,
        "cross-lingual match ({}) must clearly outscore unrelated zh note ({})",
        max_sim(&zh_rail, &en_rail),
        max_sim(&zh_rail, &zh_unrel)
    );

    stop.store(true, Ordering::Release);
    assert!(encoder.encode("stop", &stop).is_err());
}

#[derive(Default)]
pub(crate) struct Rows {
    pub(crate) vectors: HashMap<String, Vec<Vec<f32>>>,
    pub(crate) spans: HashMap<String, Vec<Range<usize>>>,
}

#[derive(Default)]
struct Progress {
    stop: AtomicBool,
    done: AtomicUsize,
    needs_model: AtomicBool,
}
struct Job {
    started: Instant,
    key: String,
    state: Arc<Progress>,
    handle: JoinHandle<Result<Rows>>,
}

#[derive(Default)]
pub(crate) struct LocalIndex {
    job: Mutex<Option<Job>>,
    pub(crate) download: assets::Download,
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
            .spawn(move || {
                // Construct only on the first cache miss. Drop runtime and tokenizer
                // as soon as this batch of changes is complete, including cancellation.
                // Never let two in-flight edits allocate two complete runtimes.
                static CPU: Mutex<()> = Mutex::new(());
                let _worker = CPU.lock().unwrap_or_else(|e| e.into_inner());
                // Keep the verified bytes alive through the last inference.
                // No unsafe lifetimes or persistent heap copy between batches.
                let data = std::cell::OnceCell::new();
                let mut model = None;
                let vectors = index_organizer_points(
                    &root,
                    MODEL,
                    WIDTH,
                    bodies,
                    |text| {
                        if model.is_none() {
                            let inputs =
                                assets::cached(&home, &progress.stop).inspect_err(|_| {
                                    progress.needs_model.store(true, Ordering::Release);
                                })?;
                            model = Some(Encoder::load(data.get_or_init(|| inputs))?);
                        }
                        model.as_mut().unwrap().encode(text, &progress.stop)
                    },
                    |done| {
                        progress.done.fetch_max(done, Ordering::Relaxed);
                        !progress.stop.load(Ordering::Acquire)
                    },
                )?;
                let mut spans = HashMap::new();
                if !long.is_empty() {
                    let (inputs, cached);
                    let tokenizer = if let Some(encoder) = &model {
                        &encoder.tokenizer
                    } else {
                        // A warm cache needs only the tokenizer for long points.
                        inputs =
                            assets::cached_tokenizer(&home, &progress.stop).inspect_err(|_| {
                                progress.needs_model.store(true, Ordering::Release);
                            })?;
                        cached = Tokenizer::load(inputs.0.as_ref(), inputs.1.as_ref())?;
                        &cached
                    };
                    for (id, text) in long {
                        ensure!(!progress.stop.load(Ordering::Acquire), "Index cancelled");
                        spans.insert(id, window_spans(tokenizer, &text));
                    }
                }
                Ok(Rows { vectors, spans })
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
