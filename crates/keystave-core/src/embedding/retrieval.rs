//! Interactive queries only read verified local assets. Explicit probes and
//! background sync may provision them. The worker accepts one window per
//! caller at a time so an entire bulk sync cannot queue ahead of a query.
use super::{assets, normalize_l2, Encoder, Purpose, WIDTH};
use anyhow::{anyhow, ensure, Result};
use std::{
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, mpsc, Mutex},
    time::{Duration, Instant},
};

#[cfg(feature = "bundled-model")]
pub(crate) fn model_state(_: &Path) -> &'static str {
    "ready"
}

#[cfg(not(feature = "bundled-model"))]
pub(crate) fn model_state(home: &Path) -> &'static str {
    assets::status(home)
}

#[cfg(feature = "bundled-model")]
pub(crate) fn prepare(_: &Path, _: &AtomicBool, _: bool) -> Result<()> {
    Ok(())
}

#[cfg(not(feature = "bundled-model"))]
pub(crate) fn prepare(home: &Path, stop: &AtomicBool, manual: bool) -> Result<()> {
    if model_state(home) != "ready" || manual {
        assets::provision(home, stop, manual)?;
    }
    Ok(())
}

struct Request {
    home: PathBuf,
    text: String,
    purpose: Purpose,
    deadline: Instant,
    reply: mpsc::Sender<Result<Vec<f32>>>,
}

pub(crate) fn retrieve(
    home: &Path,
    text: &str,
    purpose: Purpose,
    deadline: Instant,
) -> Result<Vec<f32>> {
    // Keep the sending end only. The session borrows verified buffers on
    // the worker stack, never across threads, and is dropped after inactivity.
    static WORKER: Mutex<Option<mpsc::Sender<Request>>> = Mutex::new(None);
    let (reply, result) = mpsc::channel();
    let mut request = Request {
        home: home.into(),
        text: text.to_owned(),
        purpose,
        deadline,
        reply,
    };
    {
        let mut slot = WORKER.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if slot.is_none() {
                let (tx, rx) = mpsc::channel();
                std::thread::Builder::new()
                    .name("e5-recall".into())
                    .spawn(move || run(rx))?;
                *slot = Some(tx);
            }
            match slot.as_ref().unwrap().send(request) {
                Ok(()) => break,
                Err(err) => {
                    *slot = None;
                    request = err.0;
                }
            }
        }
    }
    result
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| anyhow!("Local E5 request interrupted or timed out"))?
}

fn run(rx: mpsc::Receiver<Request>) {
    let stop = AtomicBool::new(false);
    let Ok(mut request) = rx.recv() else { return };
    'reload: loop {
        let home = request.home.clone();
        let data = assets::cached(&home, &stop);
        let encoder = match &data {
            Ok(data) => Encoder::load(data),
            Err(err) => Err(anyhow!("{err}")),
        };
        let mut encoder = match encoder {
            Ok(model) => model,
            Err(err) => {
                #[cfg(not(feature = "bundled-model"))]
                assets::needs_repair(&home);
                let _ = request.reply.send(Err(err));
                let Ok(next) = rx.recv() else { return };
                request = next;
                continue;
            }
        };
        loop {
            if request.deadline > Instant::now() {
                let result = encode(&mut encoder, &request.text, request.purpose, &stop);
                let _ = request.reply.send(result);
            }
            drop(request);
            match rx.recv_timeout(Duration::from_secs(30)) {
                Ok(next) if next.home == home => request = next,
                Ok(next) => {
                    request = next;
                    continue 'reload;
                }
                Err(_) => return,
            }
        }
    }
}

fn encode(
    encoder: &mut Encoder<'_>,
    text: &str,
    purpose: Purpose,
    stop: &AtomicBool,
) -> Result<Vec<f32>> {
    // One vector per profile chunk. A rare expansion beyond the token
    // limit still covers the tail, using the same pooling as HTTP fallback.
    let mut windows = encoder.encode_windows(text, purpose, stop)?;
    if windows.len() == 1 {
        return Ok(windows.pop().unwrap());
    }
    let mut sum = vec![0.0; WIDTH];
    for window in windows {
        for (component, value) in sum.iter_mut().zip(window) {
            *component += value;
        }
    }
    ensure!(normalize_l2(&mut sum), "Zero-norm retrieval vector");
    Ok(sum)
}
