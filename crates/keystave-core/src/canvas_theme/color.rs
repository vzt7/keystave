//! Color math for theme validation and derived colors: OKLab / OKLCH distances
//! (`docs/standards/schemas-and-modes.md` §6.2), WCAG contrast, and the auto branch palette (§6.3).

use super::normalize_hex;

/// Below this OKLCH chroma a color has no meaningful hue, so only the ΔE rules apply.
pub(super) const MIN_CHROMA_FOR_HUE: f64 = 0.04;

/// An OKLab color `(L, a, b)`.
pub(super) type Lab = (f64, f64, f64);

/// Linear-light sRGB channels of a `#RGB` / `#RRGGBB` color.
fn linear_rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let digits = normalize_hex(hex, false)?;
    let channel = |at: usize| -> Option<f64> {
        let value = f64::from(u8::from_str_radix(&digits[at..at + 2], 16).ok()?) / 255.0;
        Some(if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        })
    };
    Some((channel(1)?, channel(3)?, channel(5)?))
}

pub(super) fn oklab(hex: &str) -> Option<Lab> {
    let (r, g, b) = linear_rgb(hex)?;
    let l = (0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b).cbrt();
    let m = (0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b).cbrt();
    let s = (0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b).cbrt();
    Some((
        0.210_454_255_3 * l + 0.793_617_785_0 * m - 0.004_072_046_8 * s,
        1.977_998_495_1 * l - 2.428_592_205_0 * m + 0.450_593_709_9 * s,
        0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766_0 * s,
    ))
}

/// ΔE_OK: Euclidean distance in OKLab.
pub(super) fn delta_e(a: Lab, b: Lab) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2) + (a.2 - b.2).powi(2)).sqrt()
}

pub(super) fn hue_degrees((_, a, b): Lab) -> f64 {
    (b.atan2(a).to_degrees() + 360.0) % 360.0
}

pub(super) fn has_hue((_, a, b): Lab) -> bool {
    a.hypot(b) > MIN_CHROMA_FOR_HUE
}

fn hue_distance(a: f64, b: f64) -> f64 {
    let gap = (a - b).abs() % 360.0;
    gap.min(360.0 - gap)
}

/// Hue distance in degrees, or infinity when either color is too grey to have a hue.
pub(super) fn hue_gap(a: Lab, b: Lab) -> f64 {
    if has_hue(a) && has_hue(b) {
        hue_distance(hue_degrees(a), hue_degrees(b))
    } else {
        f64::INFINITY
    }
}

/// The `#RRGGBB` for OKLCH `(lightness, chroma, hue°)`, with out-of-gamut channels clipped.
pub(super) fn oklch_hex(lightness: f64, chroma: f64, hue: f64) -> String {
    let (a, b) = (
        chroma * hue.to_radians().cos(),
        chroma * hue.to_radians().sin(),
    );
    let l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powi(3);
    let m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powi(3);
    let s = (lightness - 0.089_484_177_5 * a - 1.291_485_548_0 * b).powi(3);
    let linear = [
        4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s,
        -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
        -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701_0 * s,
    ];
    let encoded: Vec<String> = linear
        .iter()
        .map(|&value| {
            let value = value.clamp(0.0, 1.0);
            let srgb = if value <= 0.003_130_8 {
                12.92 * value
            } else {
                1.055 * value.powf(1.0 / 2.4) - 0.055
            };
            format!("{:02X}", (srgb * 255.0).round().clamp(0.0, 255.0) as u8)
        })
        .collect();
    format!("#{}", encoded.concat())
}

/// `base` moved `amount` of the way towards `towards` in sRGB, as `#RRGGBB` (`None` for a non-hex input).
pub(super) fn mix_hex(base: &str, towards: &str, amount: f64) -> Option<String> {
    let (base, towards) = (normalize_hex(base, false)?, normalize_hex(towards, false)?);
    let channel =
        |hex: &str, at: usize| f64::from(u8::from_str_radix(&hex[at..at + 2], 16).unwrap_or(0));
    let mixed: Vec<String> = [1, 3, 5]
        .iter()
        .map(|&at| {
            let value = channel(&base, at) + (channel(&towards, at) - channel(&base, at)) * amount;
            format!("{:02X}", value.round().clamp(0.0, 255.0) as u8)
        })
        .collect();
    Some(format!("#{}", mixed.concat()))
}

/// WCAG 2 contrast ratio of two `#RRGGBB` colors (1 to 21).
pub(super) fn contrast_ratio(a: &str, b: &str) -> Option<f64> {
    let luminance =
        |hex: &str| linear_rgb(hex).map(|(r, g, b)| 0.2126 * r + 0.7152 * g + 0.0722 * b);
    let (la, lb) = (luminance(a)?, luminance(b)?);
    Some((la.max(lb) + 0.05) / (la.min(lb) + 0.05))
}

/// §6.3: hues every 2°, minus those within each reserved color's own gap (colors without a hue reserve
/// nothing); then `count` times the hue farthest from every reserved and already chosen hue (ties go to
/// the lower hue).
/// Returned in ascending order.
pub(super) fn auto_branch_hues(reserved: &[(Lab, f64)], count: usize) -> Vec<f64> {
    let reserved: Vec<(f64, f64)> = reserved
        .iter()
        .filter(|(lab, _)| has_hue(*lab))
        .map(|(lab, min_gap)| (hue_degrees(*lab), *min_gap))
        .collect();
    let reserved_hues: Vec<f64> = reserved.iter().map(|(hue, _)| *hue).collect();
    let candidates: Vec<f64> = (0..180)
        .map(|step| f64::from(step) * 2.0)
        .filter(|hue| {
            reserved
                .iter()
                .all(|(other, min_gap)| hue_distance(*hue, *other) >= *min_gap)
        })
        .collect();
    let mut picked: Vec<f64> = Vec::with_capacity(count);
    for _ in 0..count {
        let mut best: Option<(f64, f64)> = None;
        for &hue in &candidates {
            if picked.contains(&hue) {
                continue;
            }
            let nearest = reserved_hues
                .iter()
                .chain(&picked)
                .map(|other| hue_distance(hue, *other))
                .fold(f64::INFINITY, f64::min);
            if best.is_none_or(|(_, distance)| nearest > distance) {
                best = Some((hue, nearest));
            }
        }
        match best {
            Some((hue, _)) => picked.push(hue),
            None => break,
        }
    }
    picked.sort_by(f64::total_cmp);
    picked
}
