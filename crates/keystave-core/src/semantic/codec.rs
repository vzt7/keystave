//! Unit normalization, little-endian binary16 storage and cosine scores.

use crate::error::{KeystaveError, Result};

/// Converts a single IEEE-754 `f32` to IEEE-754 binary16 (`f16`) bits with round-to-nearest-even.
/// Clamps values exceeding `±65504.0` to max finite `f16` (unit vectors are always in `[-1.0, 1.0]`).
fn f32_to_f16(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let mant = bits & 0x007f_ffff;

    if exp == 0xff {
        if mant != 0 {
            return sign | 0x7e00; // NaN
        }
        return sign | 0x7bff; // clamp Inf to max finite f16
    }

    let new_exp = exp - 127 + 15;
    if new_exp >= 31 {
        return sign | 0x7bff; // clamp overflow to max finite f16 (65504.0)
    }
    if new_exp <= 0 {
        if new_exp < -10 {
            return sign; // underflow to signed zero
        }
        let m = mant | 0x0080_0000;
        let shift = (14 - new_exp) as u32;
        let half = 1u32 << (shift - 1);
        let round_up = (m & ((1u32 << shift) - 1)) > half
            || ((m & ((1u32 << shift) - 1)) == half && ((m >> shift) & 1) == 1);
        let sub = (m >> shift) + u32::from(round_up);
        return sign | (sub as u16);
    }

    let mut h_exp = new_exp as u32;
    let mut h_mant = mant >> 13;
    let rem = mant & 0x1fff;
    if rem > 0x1000 || (rem == 0x1000 && (h_mant & 1) == 1) {
        h_mant += 1;
        if h_mant == 0x0400 {
            h_mant = 0;
            h_exp += 1;
            if h_exp >= 31 {
                return sign | 0x7bff;
            }
        }
    }
    sign | ((h_exp as u16) << 10) | (h_mant as u16)
}

/// Converts IEEE-754 binary16 (`f16`) bits back into `f32`.
pub(super) fn f16_to_f32(bits: u16) -> f32 {
    let sign = u32::from(bits & 0x8000) << 16;
    let exp = u32::from((bits >> 10) & 0x1f);
    let mant = u32::from(bits & 0x03ff);

    if exp == 0 {
        if mant == 0 {
            return f32::from_bits(sign);
        }
        let mut m = mant;
        let mut e = -14i32;
        while (m & 0x0400) == 0 {
            m <<= 1;
            e -= 1;
        }
        m &= 0x03ff;
        let f_exp = ((e + 127) as u32) << 23;
        return f32::from_bits(sign | f_exp | (m << 13));
    }
    if exp == 31 {
        let f_exp = 0xffu32 << 23;
        return f32::from_bits(sign | f_exp | (mant << 13));
    }
    let f_exp = (exp + 112) << 23;
    f32::from_bits(sign | f_exp | (mant << 13))
}

pub(super) fn normalize_unit_f32(raw: &[f32]) -> Result<Vec<f32>> {
    if raw.is_empty() {
        return Err(KeystaveError::InvalidInput(
            "Embedding provider returned an empty vector".to_string(),
        ));
    }
    let mut sum_sq = 0.0f64;
    for &v in raw {
        if !v.is_finite() {
            return Err(KeystaveError::InvalidInput(
                "Embedding provider returned a non-finite vector component".to_string(),
            ));
        }
        let d = f64::from(v);
        sum_sq += d * d;
    }
    let norm = sum_sq.sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return Err(KeystaveError::InvalidInput(
            "Embedding provider returned a zero-norm vector".to_string(),
        ));
    }
    Ok(raw.iter().map(|&v| (f64::from(v) / norm) as f32).collect())
}

pub(super) fn encode_unit_f16_le(unit: &[f32]) -> Vec<u8> {
    let mut blob = Vec::with_capacity(unit.len() * 2);
    append_unit_f16_le(&mut blob, unit);
    blob
}

pub(super) fn append_unit_f16_le(blob: &mut Vec<u8>, unit: &[f32]) {
    for &v in unit {
        blob.extend_from_slice(&f32_to_f16(v).to_le_bytes());
    }
}

pub(super) fn is_unit(unit: &[f32]) -> bool {
    let norm: f32 = unit.iter().map(|v| v * v).sum();
    (0.99..=1.01).contains(&norm)
}

pub(super) fn decode_unit_f16_le(blob: &[u8]) -> Option<Vec<f32>> {
    let (values, rest) = blob.as_chunks::<2>();
    if !rest.is_empty() {
        return None;
    }
    let unit: Vec<_> = values
        .iter()
        .map(|&v| f16_to_f32(u16::from_le_bytes(v)))
        .collect();
    // Stored windows are already normalized. Skip damaged rows, including
    // non-finite values and vectors from a different width.
    is_unit(&unit).then_some(unit)
}

pub(super) fn dot_unit_f32_f16_le(q_unit: &[f32], blob: &[u8]) -> f32 {
    if blob.len() != q_unit.len() * 2 {
        return 0.0;
    }
    let (chunks, _) = blob.as_chunks::<2>();
    let mut acc = 0.0f32;
    for (&q, &chunk) in q_unit.iter().zip(chunks.iter()) {
        let bits = u16::from_le_bytes(chunk);
        acc += q * f16_to_f32(bits);
    }
    acc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f16_round_trip_preserves_unit_vector_precision() {
        let samples = [
            -1.0f32, -0.75, -0.3333, -0.001, -0.0, 0.0, 0.001, 0.1234, 0.5, 0.8765, 1.0,
        ];
        for &x in &samples {
            let h = f32_to_f16(x);
            let back = f16_to_f32(h);
            assert!(
                (x - back).abs() < 1e-3,
                "f16 round-trip drifted for {x}: got {back}"
            );
        }
        assert!(f16_to_f32(f32_to_f16(100_000.0)).is_finite());
        assert!(f16_to_f32(f32_to_f16(f32::INFINITY)).is_finite());
    }
}
