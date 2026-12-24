//! SentencePiece unigram segmentation for the bundled XLM-R vocabulary.
//! Keeping slices into the immutable word table avoids a heap trie per byte.
//! We only need IDs, not offsets, decoding or training.
use anyhow::Result;
use spm_precompiled::Precompiled;
use std::collections::HashMap;

const VOCAB: &[u8] = include_bytes!("../../../../../assets/organizer/unigram.bin");
const NORMALIZATION: &[u8] = include_bytes!("../../../../../assets/organizer/normalizer.bin");
const UNKNOWN: u32 = 3;
const SPACE: char = '▁';

pub(super) struct Tokenizer {
    vocab: HashMap<&'static str, (u32, f32)>,
    normalizer: Precompiled,
    unknown_score: f64,
    max_chars: usize,
}

#[derive(Clone, Copy)]
struct Step {
    score: f64,
    prev: usize,
    id: u32,
}

impl Tokenizer {
    pub(super) fn load() -> Result<Self> {
        let mut vocab = HashMap::with_capacity(250002);
        let mut min_score = 0.0f32;
        let mut max_chars = 0;
        let mut bytes = VOCAB;
        // Each record is the original score, byte length and UTF-8 text.
        // Order is the token ID. This is a compiled asset, never project data.
        while !bytes.is_empty() {
            let (score, rest) = bytes.split_at(4);
            let score = f32::from_le_bytes(score.try_into()?);
            let (token, rest) = rest[1..].split_at(rest[0] as usize);
            let token = std::str::from_utf8(token)?;
            min_score = min_score.min(score);
            max_chars = max_chars.max(token.chars().count());
            vocab.insert(token, (vocab.len() as u32, score));
            bytes = rest;
        }
        Ok(Self {
            normalizer: Precompiled::from(NORMALIZATION)?,
            vocab,
            max_chars,
            unknown_score: f64::from(min_score) - 10.0,
        })
    }

    pub(super) fn encode(&self, text: &str) -> Vec<u32> {
        let mut output = Vec::new();
        let mut path = Vec::new();
        let mut word = String::new();
        let normalized = self.normalizer.normalize_string(text);
        for segment in normalized.split_whitespace() {
            word.clear();
            if !segment.starts_with(SPACE) {
                word.push(SPACE);
            }
            word.push_str(segment);
            path.clear();
            path.resize(
                word.len() + 1,
                Step {
                    score: f64::NEG_INFINITY,
                    prev: 0,
                    id: UNKNOWN,
                },
            );
            path[0].score = 0.;
            // Best total log likelihood ending at each UTF-8 boundary.
            for (start, _) in word.char_indices() {
                for (n, (offset, c)) in word[start..]
                    .char_indices()
                    .take(self.max_chars)
                    .enumerate()
                {
                    let end = start + offset + c.len_utf8();
                    let (id, score) = match self.vocab.get(&word[start..end]) {
                        Some(&(id, score)) => (id, f64::from(score)),
                        None if n == 0 => (UNKNOWN, self.unknown_score),
                        None => continue,
                    };
                    let score = path[start].score + score;
                    if score > path[end].score {
                        path[end] = Step {
                            score,
                            prev: start,
                            id,
                        };
                    }
                }
            }
            let base = output.len();
            let mut end = word.len();
            while end > 0 {
                let step = path[end];
                if step.id != UNKNOWN || output.len() == base || output.last() != Some(&UNKNOWN) {
                    output.push(step.id);
                }
                end = step.prev;
            }
            output[base..].reverse();
        }
        output
    }
}

#[test]
fn matches_reference_ids() {
    let tokenizer = Tokenizer::load().unwrap();
    assert_eq!(tokenizer.vocab.len(), 250002);
    // Reference IDs from the unmodified upstream tokenizer without BOS/EOS.
    for (text, expected) in [
        (
            "缺货需要补货。",
            vec![6, 22605, 24781, 2745, 41506, 24781, 30],
        ),
        (
            "库存不足 reorder now.",
            vec![6, 192447, 23737, 456, 80596, 5036, 5],
        ),
        (
            "When will the order arrive?",
            vec![14847, 1221, 70, 12989, 54410, 32],
        ),
        (
            "供应商：Café — 42!",
            vec![6, 101714, 12, 20370, 30913, 292, 4828, 38],
        ),
        (
            "Light rail service ends at eleven every night.",
            vec![30948, 6, 68823, 4516, 3564, 7, 99, 103155, 11907, 17431, 5],
        ),
    ] {
        assert_eq!(tokenizer.encode(text), expected);
    }
}
