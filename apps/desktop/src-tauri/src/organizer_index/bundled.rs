//! The bundled edition maps the three reference assets directly from its
//! executable. Its model is always available, even with an empty app home.
use super::Assets;
use std::{path::Path, sync::atomic::AtomicBool};

pub(super) const BUNDLED: Assets<&[u8]> = Assets {
    weights: include_bytes!("../../../../../assets/organizer/e5-small.ort"),
    vocab: include_bytes!("../../../../../assets/organizer/unigram.bin"),
    normalization: include_bytes!("../../../../../assets/organizer/normalizer.bin"),
};

pub(super) fn cached(_: &Path, _: &AtomicBool) -> anyhow::Result<Assets<&'static [u8]>> {
    Ok(BUNDLED)
}

pub(super) fn cached_tokenizer(
    _: &Path,
    _: &AtomicBool,
) -> anyhow::Result<(&'static [u8], &'static [u8])> {
    Ok((BUNDLED.vocab, BUNDLED.normalization))
}

// Keep the organizer's scheduling path identical in both editions. The
// bundled edition has no network worker, mutable state or pending downloads.
#[derive(Default)]
pub(crate) struct Download;

impl Download {
    pub(crate) fn advance(&self, _: &Path, _: bool) {}
    pub(crate) fn retry(&self) {}
    pub(crate) fn cancel(&self) {}
    pub(crate) fn report(&self, _: &mut serde_json::Value) {}
    pub(crate) fn status(&self) -> Option<&'static str> {
        None
    }
}

#[test]
fn offline_model_never_needs_a_shared_cache() {
    let home = tempfile::tempdir().unwrap();
    let index = super::LocalIndex::default();
    index.download.advance(home.path(), false);
    index.download.retry();
    index.download.advance(home.path(), true);
    assert!(index.download.status().is_none());
    let stop = AtomicBool::new(false);
    let data = cached(home.path(), &stop).unwrap();
    let mut encoder = super::Encoder::load(&data).unwrap();
    let windows = encoder.encode("末班车 Last train", &stop).unwrap();
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].len(), super::WIDTH);
    assert!(!home.path().join("models").exists());
}
