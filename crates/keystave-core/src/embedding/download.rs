//! One transfer per desktop host. It never holds the controller, queue,
//! project database or inference lock while reading files or the network.
use super::assets;
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Download(Mutex<State>);

#[derive(Default)]
enum State {
    #[default]
    Unknown,
    Missing,
    Ready,
    Fetching {
        stop: Arc<AtomicBool>,
        handle: JoinHandle<bool>,
        attempt: usize,
    },
    Offline {
        retry: Instant,
        attempt: usize,
    },
}

impl State {
    fn failed(now: Instant, attempt: usize) -> Self {
        let delays = [30, 120, 600, 1800];
        Self::Offline {
            retry: now + Duration::from_secs(delays[attempt.min(delays.len() - 1)]),
            attempt: attempt.saturating_add(1),
        }
    }

    fn advance(&mut self, home: &Path, repair: bool, now: Instant) {
        if let Self::Fetching { handle, .. } = self {
            if !handle.is_finished() {
                return;
            }
            let Self::Fetching {
                handle, attempt, ..
            } = std::mem::take(self)
            else {
                unreachable!()
            };
            *self = if handle.join().unwrap_or(false) {
                Self::Ready
            } else {
                Self::failed(now, attempt)
            };
        }
        // A manual import, cache removal or another process's repair can
        // change the model independently of the organizer's retry timer.
        if !repair && assets::local_model_state(home) == "ready" {
            *self = Self::Ready;
            return;
        }
        if !assets::local_model_download_allowed(home) {
            *self = Self::Missing;
            return;
        }
        let attempt = match self {
            Self::Offline { retry, .. } if now < *retry => return,
            Self::Offline { attempt, .. } => *attempt,
            _ => 0,
        };
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        let home = home.to_owned();
        *self = match std::thread::Builder::new()
            .name("organizer-model".into())
            .spawn(move || assets::provision(&home, &cancelled, true).is_ok())
        {
            Ok(handle) => Self::Fetching {
                stop,
                handle,
                attempt,
            },
            Err(_) => Self::failed(now, attempt),
        };
    }
}

impl Download {
    pub fn advance(&self, home: &Path, repair: bool) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .advance(home, repair, Instant::now());
    }

    pub fn status(&self) -> Option<&'static str> {
        match *self.0.lock().unwrap_or_else(|e| e.into_inner()) {
            State::Missing => Some("missing"),
            State::Fetching { .. } => Some("downloading"),
            State::Offline { .. } => Some("offline"),
            _ => None,
        }
    }

    pub fn report(&self, result: &mut serde_json::Value) {
        if result["enabled"] == true && result["retrieval"] == "local" {
            if let Some(status) = self.status() {
                result["progress"]["model"] = status.into();
            }
        }
    }

    pub fn retry(&self) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let State::Offline { retry, .. } = &mut *state {
            *retry = Instant::now();
        }
    }

    pub fn cancel(&self) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let State::Fetching { stop, .. } = &*state {
            stop.store(true, Ordering::Release);
            *state = State::Unknown;
        }
    }
}

#[test]
fn automatic_retry_backs_off_without_holding_up_polling() {
    let home = tempfile::tempdir().unwrap();
    assets::set_local_model_download_allowed(home.path(), true).unwrap();
    let now = Instant::now();
    for (attempt, seconds) in [30, 120, 600, 1800, 1800].into_iter().enumerate() {
        let mut state = State::failed(now, attempt);
        let next = now + Duration::from_secs(seconds);
        state.advance(home.path(), false, next - Duration::from_secs(1));
        assert!(matches!(state, State::Offline { retry, .. } if retry == next));
    }
}
