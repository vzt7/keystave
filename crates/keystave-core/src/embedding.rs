//! Pinned CPU-only E5 assets and inference for headless recall and desktop
//! organization. Index separate point and passage vectors for these tasks.
use anyhow::{ensure, Result};
use ort::{
    session::{InMemorySession, Session},
    value::Tensor,
};
use std::{
    ops::Range,
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, Mutex,
    },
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

#[cfg(feature = "bundled-model")]
pub use bundled::Download;
#[cfg(not(feature = "bundled-model"))]
pub use download::Download;
pub mod points;
mod retrieval;
pub(crate) use retrieval::{model_state, prepare, retrieve};

pub(crate) const RETRIEVAL_MODEL_KEY: &str =
    "builtin::multilingual-e5-small::w4a8-query-passage-cal-v1";
pub const MODEL: &str = "e5-small-w4a8-win-v1";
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

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Purpose {
    Point,
    Query,
    Passage,
}

// The organizer and retrieval sessions have independent lifetimes. Limit
// CPU inference across both, yielding between windows to waiting queries.
struct Permit;
struct Inference {
    busy: bool,
    queries: usize,
}

static CPU: Mutex<Inference> = Mutex::new(Inference {
    busy: false,
    queries: 0,
});
static AVAILABLE: Condvar = Condvar::new();

impl Permit {
    fn acquire(purpose: Purpose) -> Self {
        let priority = purpose == Purpose::Query;
        let mut state = CPU.lock().unwrap_or_else(|e| e.into_inner());
        state.queries += usize::from(priority);
        let mut state = AVAILABLE
            .wait_while(state, |s| s.busy || (!priority && s.queries > 0))
            .unwrap_or_else(|e| e.into_inner());
        state.queries -= usize::from(priority);
        state.busy = true;
        Self
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        CPU.lock().unwrap_or_else(|e| e.into_inner()).busy = false;
        AVAILABLE.notify_all();
    }
}

struct Encoder<'a> {
    tokenizer: Tokenizer<'a>,
    query: Vec<u32>,
    passage: Vec<u32>,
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
        Tokenizer::load(&data.vocab, &data.normalization)
    }

    fn load(data: &'a Assets<impl AsRef<[u8]>>) -> Result<Self> {
        let tokenizer = Self::tokenizer(data)?;
        let query = tokenizer.encode("query:");
        let passage = tokenizer.encode("passage:");
        let session = Session::builder()?
            .with_intra_threads(2)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .with_intra_op_spinning(false)
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .commit_from_memory_directly(data.weights.as_ref())?;
        Ok(Self {
            tokenizer,
            query,
            passage,
            session,
        })
    }

    fn encode(&mut self, text: &str, stop: &AtomicBool) -> Result<Vec<Vec<f32>>> {
        self.encode_windows(text, Purpose::Point, stop)
    }

    fn encode_windows(
        &mut self,
        text: &str,
        purpose: Purpose,
        stop: &AtomicBool,
    ) -> Result<Vec<Vec<f32>>> {
        let prefix_ids = if purpose == Purpose::Passage {
            &self.passage
        } else {
            &self.query
        };
        let ids = self.tokenizer.encode(text);
        let mut results = Vec::new();
        for range in windows(ids.len(), prefix_ids.len()) {
            let _permit = Permit::acquire(purpose);
            ensure!(!stop.load(Ordering::Relaxed), "Index cancelled");
            let seq_len = 2 + prefix_ids.len() + range.len();
            let mut input = Vec::with_capacity(seq_len);
            input.push(0i64);
            input.extend(prefix_ids.iter().copied().map(i64::from));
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
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/organizer");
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

#[test]
fn retrieval_calibrates_both_roles_and_keeps_passages_distinct_from_points() {
    let data = test_assets();
    let mut encoder = Encoder::load(&data).unwrap();
    let stop = AtomicBool::new(false);
    let text = "轻轨每晚十一点后停止运行。";
    let point = encoder.encode(text, &stop).unwrap().remove(0);
    let query = encoder
        .encode_windows(text, Purpose::Query, &stop)
        .unwrap()
        .remove(0);
    let passage = encoder
        .encode_windows(text, Purpose::Passage, &stop)
        .unwrap()
        .remove(0);
    let translated = encoder
        .encode_windows(
            "Light rail service ends at eleven every night.",
            Purpose::Query,
            &stop,
        )
        .unwrap()
        .remove(0);
    let unrelated = encoder
        .encode_windows("夜班护士抽签选出本周值日生。", Purpose::Passage, &stop)
        .unwrap()
        .remove(0);
    let score = |v: &[f32]| v.iter().zip(&translated).map(|(a, b)| a * b).sum::<f32>();
    assert_ne!(query, passage);

    assert_ne!(point, passage);
    assert!(score(&passage) > score(&unrelated) + 0.1);
    let food = encoder
        .encode_windows("夏季水果需要保持冷藏。", Purpose::Passage, &stop)
        .unwrap()
        .remove(0);
    assert!(score(&food) < crate::semantic::SemanticRecallConfig::default().min_score as f32);
    assert!(score(&passage) >= crate::semantic::SemanticRecallConfig::default().min_score as f32);
    assert!(point
        .iter()
        .zip(query)
        .all(|(left, right)| (left - right).abs() < 1e-5));
}
