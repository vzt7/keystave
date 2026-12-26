//! Scope-bound local matching. This path never checks the plugin or its credentials.
use super::{assets, window_spans, Encoder, Tokenizer, MODEL, WIDTH};
use crate::semantic::index_organizer_points;
use anyhow::{ensure, Result};
use std::{
    collections::HashMap,
    ops::Range,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex,
    },
};

#[derive(Default)]
pub struct Rows {
    pub vectors: HashMap<String, Vec<Vec<f32>>>,
    pub spans: HashMap<String, Vec<Range<usize>>>,
}

#[derive(Default)]
pub struct Progress {
    pub stop: AtomicBool,
    pub done: AtomicUsize,
    pub needs_model: AtomicBool,
}

pub fn index_points(
    home: &Path,
    root: &Path,
    bodies: Vec<(String, String)>,
    long: Vec<(String, String)>,
    progress: &Progress,
) -> Result<Rows> {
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
        root,
        MODEL,
        WIDTH,
        bodies,
        |text| {
            if model.is_none() {
                let inputs = assets::cached(home, &progress.stop).inspect_err(|_| {
                    if !progress.stop.load(Ordering::Acquire) {
                        assets::needs_repair(home);
                    }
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
            inputs = assets::cached_tokenizer(home, &progress.stop).inspect_err(|_| {
                if !progress.stop.load(Ordering::Acquire) {
                    assets::needs_repair(home);
                }
                progress.needs_model.store(true, Ordering::Release);
            })?;
            cached = Tokenizer::load(&inputs.0, &inputs.1)?;
            &cached
        };
        for (id, text) in long {
            ensure!(!progress.stop.load(Ordering::Acquire), "Index cancelled");
            spans.insert(id, window_spans(tokenizer, &text));
        }
    }
    Ok(Rows { vectors, spans })
}
