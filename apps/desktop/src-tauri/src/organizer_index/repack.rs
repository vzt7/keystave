//! Reproduce the pinned E5-small export without a general ONNX parser or a
//! Python runtime. The caller verifies both upstream files before conversion
//! and the resulting bytes before publishing or using any of them.
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};

const LAYOUT: &[u8] = include_bytes!("../../../../../assets/organizer/layout.bin");
const ORT_BYTES: usize = 71_283_856;
const WORDS: usize = 250_037;
const WIDTH: usize = 384;
const TABLE_OFFSET: usize = 517_966;
const ZERO: u8 = 143;
const SCALE: f32 = f32::from_bits(0x3c1a8a8b);

fn number(layout: &mut &[u8]) -> Result<usize> {
    let (word, rest) = layout
        .split_first_chunk::<4>()
        .context("Short model layout")?;
    *layout = rest;
    Ok(u32::from_le_bytes(*word) as usize)
}

// Per-word scales must reproduce prepare.py's float32 operations in order,
// including round-to-nearest-even. Avoid expanding the entire table to f32.
fn pack(table: &[u8], out: &mut Vec<u8>, stop: &AtomicBool) -> Result<Vec<u8>> {
    let mut scales = Vec::with_capacity(WORDS * 4);
    for row in table.as_chunks::<WIDTH>().0 {
        ensure!(!stop.load(Ordering::Relaxed), "Model conversion cancelled");
        let peak = row.iter().map(|b| b.abs_diff(ZERO)).max().unwrap_or(0);
        let scale = (f32::from(peak) * SCALE / 7.).max(1e-10);
        scales.extend_from_slice(&scale.to_le_bytes());
        let code = |x: u8| {
            let value = (f32::from(x) - f32::from(ZERO)) * SCALE;
            ((value / scale).round_ties_even() + 8.) as u8
        };
        let (hi, lo) = row.split_at(WIDTH / 2);
        out.extend(hi.iter().zip(lo).map(|(&a, &b)| (code(a) << 4) | code(b)));
    }
    Ok(scales)
}

pub(super) fn weights(onnx: &[u8], stop: &AtomicBool) -> Result<Vec<u8>> {
    ensure!(onnx.len() == 118_054_593, "Unexpected ONNX size");
    let mut layout = LAYOUT;
    let mut out = Vec::with_capacity(ORT_BYTES);
    let mut scales = Vec::new();
    loop {
        ensure!(!stop.load(Ordering::Acquire), "Model conversion cancelled");
        // Each entry contains literal graph bytes, then a tensor copied
        // from the verified upstream file or produced by the word packer.
        let literal = number(&mut layout)?;
        let count = number(&mut layout)?;
        let source = number(&mut layout)?;
        let (chunk, rest) = layout
            .split_at_checked(literal)
            .context("Bad graph header")?;
        layout = rest;
        out.extend_from_slice(chunk);
        if count == 0 {
            ensure!(
                out.len() == ORT_BYTES && layout.is_empty(),
                "Incomplete model"
            );
            return Ok(out);
        }
        let before = out.len();
        match source {
            0xffff_ffff => {
                let table = onnx
                    .get(TABLE_OFFSET..TABLE_OFFSET + WORDS * WIDTH)
                    .context("Missing word table")?;
                scales = pack(table, &mut out, stop)?;
            }
            0xffff_fffe => out.extend_from_slice(&scales),
            _ => {
                let tensor = onnx
                    .get(source..)
                    .and_then(|s| s.get(..count))
                    .context("Invalid tensor offset")?;
                out.extend_from_slice(tensor);
            }
        }
        ensure!(out.len() - before == count, "Unexpected tensor size");
    }
}

pub(super) fn tokenizer(json: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
    #[derive(Deserialize)]
    struct Tokenizer {
        model: Model,
        normalizer: Normalizer,
    }
    #[derive(Deserialize)]
    struct Model {
        vocab: Vec<(String, f64)>,
    }
    #[derive(Deserialize)]
    struct Normalizer {
        #[serde(default)]
        precompiled_charsmap: Option<String>,
        #[serde(default)]
        normalizers: Vec<NormalizerStep>,
    }
    #[derive(Deserialize)]
    struct NormalizerStep {
        #[serde(default)]
        precompiled_charsmap: Option<String>,
    }
    let data: Tokenizer = serde_json::from_slice(json)?;
    let mut vocab = Vec::with_capacity(3_831_355);
    for (word, score) in data.model.vocab {
        vocab.extend_from_slice(&(score as f32).to_le_bytes());
        vocab.push(u8::try_from(word.len())?);
        vocab.extend_from_slice(word.as_bytes());
    }
    let charsmap = data
        .normalizer
        .precompiled_charsmap
        .or_else(|| {
            data.normalizer
                .normalizers
                .into_iter()
                .find_map(|step| step.precompiled_charsmap)
        })
        .context("Missing precompiled_charsmap in tokenizer normalizer")?;
    Ok((vocab, STANDARD.decode(charsmap)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantization_pairs_row_halves_and_preserves_numpy_rounding() {
        let mut row = [ZERO; WIDTH];
        for (i, distance) in [1, 3, 5, 7, 9, 11, 13, 14].into_iter().enumerate() {
            row[i] += distance;
            row[WIDTH / 2 + i] -= distance;
        }
        let mut codes = Vec::new();
        let stop = AtomicBool::new(false);
        let scales = pack(&row, &mut codes, &stop).unwrap();
        let expected_scale = (14.0f32 * SCALE / 7.0).to_le_bytes();
        assert_eq!(scales, expected_scale);
        assert_eq!(codes.len(), WIDTH / 2);
        assert_eq!(
            &codes[..8],
            &[0x88, 0xa6, 0xa6, 0xc4, 0xc4, 0xe2, 0xe2, 0xf1]
        );
        assert!(codes[8..].iter().all(|&c| c == 0x88));
        stop.store(true, Ordering::Release);
        assert!(pack(&row, &mut codes, &stop).is_err());
        assert!(weights(&[], &stop).is_err());
    }

    #[test]
    fn tokenizer_preserves_ids_utf8_byte_lengths_and_normalizer() {
        let flat = r#"{"model":{"vocab":[["中",1.0],["a",-0.5]]},"normalizer":{"precompiled_charsmap":"AP8="}}"#;
        let (vocab, normalization) = tokenizer(flat.as_bytes()).unwrap();
        assert_eq!(vocab, b"\0\0\x80\x3f\x03\xe4\xb8\xad\0\0\0\xbf\x01a");
        assert_eq!(normalization, [0, 255]);
        let seq = r#"{"model":{"vocab":[["中",1.0],["a",-0.5]]},"normalizer":{"type":"Sequence","normalizers":[{"type":"Precompiled","precompiled_charsmap":"AP8="},{"type":"Replace"}]}}"#;
        assert_eq!(tokenizer(seq.as_bytes()).unwrap(), (vocab, normalization));
        assert!(tokenizer(flat.replace("AP8=", "*").as_bytes()).is_err());
        assert!(tokenizer(flat.replace('中', &"a".repeat(256)).as_bytes()).is_err());
    }
}
