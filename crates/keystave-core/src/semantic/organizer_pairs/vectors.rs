//! Rank a bounded set of neighbors from the built-in or plugin graph cache.
//! There are no provider calls during second-pass discovery.
use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::HashMap;
use std::ops::Range;
use std::path::Path;

use super::{pair, Catalog, Pair};
use crate::graph::MAIN_BRANCH;
use crate::semantic::{
    codec::{decode_unit_f16_le, is_unit},
    dominant_dimensions, GraphIndexSnapshot, SemanticRecallConfig, VectorIndex,
};
use crate::Result;

struct Window<'a> {
    node: usize,
    unit: Cow<'a, [f32]>,
    // UTF-8 byte range in the point body. Empty for untruncated points.
    span: (usize, usize),
}

#[derive(Default)]
pub(super) struct Index<'a> {
    pub(super) indexed: usize,
    windows: Vec<Window<'a>>,
    min_score: f64,
    top_k: usize,
}

/// Local rows store one or more unit window vectors per point. Borrow rather
/// than copy the host index. Ignore malformed, mixed-width or out-of-scope rows.
pub(super) fn local<'a>(
    catalog: &Catalog<'_>,
    rows: &'a HashMap<String, Vec<Vec<f32>>>,
    spans: &HashMap<String, Vec<Range<usize>>>,
) -> Index<'a> {
    let mut windows = Vec::new();
    let mut widths = HashMap::new();
    for (node, point) in catalog.points.iter().enumerate() {
        let Some(point_windows) = rows.get(&point.id).filter(|ws| !ws.is_empty()) else {
            continue;
        };
        let Some(width) = point_windows.first().map(Vec::len).filter(|&w| w > 0) else {
            continue;
        };
        if !point_windows.iter().all(|v| v.len() == width && is_unit(v)) {
            continue;
        }
        *widths.entry(width).or_insert(0usize) += 1;
        let ranges = spans
            .get(&point.id)
            .filter(|rs| rs.len() == point_windows.len());
        for (i, unit) in point_windows.iter().enumerate() {
            windows.push(Window {
                node,
                unit: Cow::Borrowed(unit.as_slice()),
                span: ranges
                    .map(|rs| (rs[i].start, rs[i].end))
                    .unwrap_or_default(),
            });
        }
    }
    if let Some((width, _)) = widths
        .into_iter()
        .max_by_key(|&(dims, count)| (count, dims))
    {
        windows.retain(|w| w.unit.len() == width);
    }
    let mut indexed_nodes = windows.iter().map(|w| w.node).collect::<Vec<_>>();
    indexed_nodes.sort_unstable();
    indexed_nodes.dedup();
    let indexed = indexed_nodes.len();
    representatives(catalog, &mut windows);
    Index {
        indexed,
        windows,
        min_score: 0.20,
        top_k: 6,
    }
}

/// A template with hundreds of variations should not get hundreds of
/// chances to win a match. Pick the actual point nearest the group mean,
/// preferring a writable owner. All individual aliases still rank normally.
fn representatives(catalog: &Catalog<'_>, windows: &mut Vec<Window<'_>>) {
    let mut groups = HashMap::new();
    for w in windows.iter() {
        if let Some(group) = catalog.templates[w.node] {
            let center = groups
                .entry(group)
                .or_insert_with(|| vec![0.; w.unit.len()]);
            for (sum, v) in center.iter_mut().zip(w.unit.iter()) {
                *sum += *v;
            }
        }
    }
    let mut best = HashMap::new();
    for w in windows.iter() {
        if let Some(group) = catalog.templates[w.node] {
            let fit: f32 = groups[&group]
                .iter()
                .zip(w.unit.iter())
                .map(|(x, y)| x * y)
                .sum();
            let score = (catalog.points[w.node].owned, fit);
            let choice = best.entry(group).or_insert((score, w.node));
            if score > choice.0 {
                *choice = (score, w.node);
            }
        }
    }
    windows.retain(|w| catalog.templates[w.node].is_none_or(|g| best[&g].1 == w.node));
}

/// Sign bits of sparse projections. Rotating the signature gives multiple
/// orderings to find nearby windows without constructing an all-pairs matrix.
fn signature(unit: &[f32]) -> u64 {
    let mut sums = [0f32; 64];
    for (i, &value) in unit.iter().enumerate() {
        // Stable mixing keeps the same index regardless of insertion order.
        let h = (i as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        sums[(h >> 58) as usize] += if h & (1 << 57) == 0 { value } else { -value };
    }
    sums.into_iter()
        .fold(0, |bits, v| (bits << 1) | u64::from(v > 0.0))
}

// Independent lanes let the compiler vectorize the inner product without
// allocating a score matrix or requiring CPU-specific instructions.
fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let (x, ax) = a.as_chunks::<16>();
    let (y, by) = b.as_chunks::<16>();
    let mut sums = [0.0f32; 16];
    for (u, v) in x.iter().zip(y) {
        for i in 0..16 {
            sums[i] += u[i] * v[i];
        }
    }
    sums.iter().sum::<f32>() + ax.iter().zip(by).map(|(l, r)| l * r).sum::<f32>()
}

const EXACT_WINDOWS: usize = 4096;
const EXACT_FOLDER_WINDOWS: usize = 256;

fn visit_neighbors(
    windows: &[Window],
    folders: &[Option<&str>],
    mut visit: impl FnMut(&Window, &Window),
) {
    // Keep small and medium vaults exact. The per-point shortlists below
    // are bounded, so even the exact path never materializes a score matrix.
    if windows.len() <= EXACT_WINDOWS {
        for (i, a) in windows.iter().enumerate() {
            for b in &windows[i + 1..] {
                visit(a, b);
            }
        }
        return;
    }

    let mut order: Vec<_> = windows
        .iter()
        .enumerate()
        .map(|(i, w)| (signature(&w.unit), i))
        .collect();
    let mut near = vec![Vec::new(); windows.len()];
    for shift in (0..64).step_by(8) {
        order.sort_unstable_by_key(|&(bits, i)| (bits.rotate_left(shift), i));
        for (pos, &(_, i)) in order.iter().enumerate() {
            for &(_, j) in order[pos + 1..].iter().take(12) {
                near[i.min(j)].push(i.max(j));
            }
        }
    }
    // Imported folders must not evict a small collection's nearest
    // neighbors from every approximate probe. Bound the additional work
    // per window, and deduplicate before visiting any pair.
    let mut groups: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, window) in windows.iter().enumerate() {
        if let Some(folder) = folders[window.node] {
            groups.entry(folder).or_default().push(i);
        }
    }
    for group in groups.values().filter(|g| g.len() <= EXACT_FOLDER_WINDOWS) {
        for (pos, &i) in group.iter().enumerate() {
            near[i].extend_from_slice(&group[pos + 1..]);
        }
    }
    for (i, mut js) in near.into_iter().enumerate() {
        js.sort_unstable();
        js.dedup();
        for j in js {
            visit(&windows[i], &windows[j]);
        }
    }
}

pub(super) fn plugin(
    root: &Path,
    cfg: &SemanticRecallConfig,
    catalog: &Catalog<'_>,
) -> Result<Index<'static>> {
    let Some(index) = VectorIndex::read_only(root)? else {
        return Ok(Index::default());
    };
    let model = cfg.model_key();
    let mut snap =
        GraphIndexSnapshot::read(root, Some(MAIN_BRANCH), cfg.model_profile().max_chunk_chars)?;
    snap.desired_docs
        .retain(|d| d.tier == "case" && catalog.by_id.contains_key(d.node_id.as_str()));
    let Some((dims, _)) = dominant_dimensions(&snap.desired_docs, &index.metadata()?, &model)
    else {
        return Ok(Index::default());
    };
    let Some(width) = dims.checked_mul(2) else {
        return Ok(Index::default());
    };
    let eligible = catalog.by_id.keys().map(|s| s.to_string()).collect();
    let mut blobs = index.candidates(
        MAIN_BRANCH,
        &model,
        dims,
        &eligible,
        &snap.active_branch_hashes,
    )?;
    let mut windows = Vec::new();
    let mut indexed = 0;
    for doc in snap.desired_docs {
        let Some(blob) = blobs.remove(&doc.node_id) else {
            continue;
        };
        if doc.chunks.len().checked_mul(width) != Some(blob.len()) {
            continue;
        }
        let node = catalog.by_id[doc.node_id.as_str()];
        let Some(parts) = blob
            .chunks_exact(width)
            .map(decode_unit_f16_le)
            .collect::<Option<Vec<_>>>()
        else {
            continue;
        };
        indexed += 1;
        windows.extend(parts.into_iter().enumerate().map(|(i, unit)| {
            Window {
                node,
                unit: Cow::Owned(unit),
                span: doc
                    .body_range(i, &catalog.points[node].content)
                    .map(|range| (range.start, range.end))
                    .unwrap_or_default(),
            }
        }));
    }
    windows.sort_by_key(|w| w.node);

    Ok(Index {
        indexed,
        windows,
        min_score: cfg.min_score,
        top_k: cfg.top_k.min(6),
    })
}

// Score ties are broken deterministically by content order. Keep only the
// best example per neighboring template and a single overflow item for
// detecting ties. Memory is linear even for a dense cluster of near copies.
type Spans = [(usize, usize); 2];
type Hit = (Reverse<u16>, Pair, Spans);
type Neighbor = (Hit, usize);

fn offer(list: &mut Vec<Neighbor>, candidate: Neighbor, top_k: usize) {
    if list.len() > top_k && list[top_k] <= candidate {
        return;
    }
    if let Some(i) = list.iter().position(|v| v.1 == candidate.1) {
        if list[i] <= candidate {
            return;
        }
        list.remove(i);
    }
    let pos = list.partition_point(|&v| v < candidate);
    list.insert(pos, candidate);
    list.truncate(top_k + 1);
}

// The overflow neighbor estimates the local background. Apply a relative
// margin in the global ranking and reject ties at both cutoffs. Already
// reviewed pairs stay in the ranking to avoid exposing weaker hits on rescan.
fn reciprocal(mut near: Vec<Vec<Neighbor>>, k: usize, relative_margin: bool, extra: &mut Vec<Hit>) {
    for list in &mut near {
        if let Some(&((Reverse(tail), ..), _)) = list.get(k) {
            let ((Reverse(best), ..), _) = list[0];
            let floor = if relative_margin {
                tail + (best - tail) / 4
            } else {
                tail
            };
            list.retain(|&((Reverse(score), ..), _)| score > floor);
        }
    }
    for (i, list) in near.iter().enumerate() {
        for &(hit, j) in list {
            if i < j && near[j].contains(&(hit, i)) {
                extra.push(hit);
            }
        }
    }
}

impl Index<'_> {
    pub(super) fn supplement(&self, catalog: &Catalog<'_>) -> Vec<(Pair, Spans)> {
        if self.windows.len() < 2 {
            return Vec::new();
        }
        let mut near = vec![Vec::new(); catalog.points.len()];
        // Keep a small reciprocal shortlist per top-level source folder.
        // Repeated templates are already represented by their group and
        // cannot consume these slots. No path is a match by itself.
        let mut local = vec![Vec::new(); catalog.points.len()];
        let folders: Vec<_> = catalog
            .sources
            .iter()
            .enumerate()
            .map(|(i, paths)| {
                if catalog.templates[i].is_some() {
                    return None;
                }
                let source = paths.first()?.strip_prefix("sources/")?;
                Some(source.split_once('/').map_or("", |(dir, _)| dir))
            })
            .collect();
        let local_k = self.top_k.min(2);
        visit_neighbors(&self.windows, &folders, |a, b| {
            let ids = pair(a.node, b.node);
            let ga = catalog.templates[a.node].unwrap_or(a.node);
            let gb = catalog.templates[b.node].unwrap_or(b.node);
            if ga == gb || !catalog.eligible(ids) {
                return;
            }
            let similarity: f32 = cosine(&a.unit, &b.unit);
            if f64::from(similarity) < self.min_score {
                return;
            }
            let score = Reverse((similarity * 1000.0).round() as u16);
            let spans = if a.node == ids.0 {
                [a.span, b.span]
            } else {
                [b.span, a.span]
            };
            let hit = (score, ids, spans);
            offer(&mut near[ga], (hit, gb), self.top_k);
            offer(&mut near[gb], (hit, ga), self.top_k);
            if similarity >= 0.30 && folders[ids.0].is_some() && folders[ids.0] == folders[ids.1] {
                offer(&mut local[ga], (hit, gb), local_k);
                offer(&mut local[gb], (hit, ga), local_k);
            }
        });
        let mut extra = Vec::new();
        reciprocal(near, self.top_k, true, &mut extra);
        reciprocal(local, local_k, false, &mut extra);
        extra.sort_unstable();
        extra.dedup();
        extra
            .into_iter()
            .map(|(_, ids, spans)| (ids, spans))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;

    use super::*;
    use crate::semantic::{
        index::NodeVectors, load_semantic_config, organizer_pairs, organizer_vector_stamp,
        SEMANTIC_RECALL_PLUGIN_ID,
    };
    use crate::Vault;
    use serde_json::json;

    #[test]
    fn delayed_matching_windows_are_eligible_only_with_current_hashes_and_dimensions() {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().join("notes");
        let home = tmp.path().join("home");
        let mut vault = Vault::init_bare(&root).unwrap();
        let file = root.join(".keystave/cases/demo.md");
        let source=format!("---\ncase_id: demo\ntitle: Demo\n---\n- [fact] #a {}迟迟未能入睡\n- [fact] #b Nightly caffeine\n","甲".repeat(2000));
        fs::write(&file, &source).unwrap();
        vault.sync_all().unwrap();
        fs::create_dir(&home).unwrap();
        fs::write(
            home.join("plugins.json"),
            json!({"enabled_map":{SEMANTIC_RECALL_PLUGIN_ID:true}}).to_string(),
        )
        .unwrap();
        let mut points = vault.organizer_graph().unwrap();
        points[0].owned = true;
        let discover = |nodes: &[_]| {
            organizer_pairs(&root, &home, nodes, &BTreeMap::new(), |_, _| false).unwrap()
        };
        let stamp = || organizer_vector_stamp(&root, &home).unwrap();
        assert_eq!(discover(&points).vectors, Some((0, 2)));
        let target = crate::semantic::cache::CacheTarget::capture(
            &root,
            crate::semantic::index::VECTORS_DB_FILE,
        )
        .unwrap();
        let mut index = VectorIndex::open(target, rusqlite::OpenFlags::default()).unwrap();
        let cfg = load_semantic_config(&home, Some(&root));
        assert!(!cfg.index_sources);
        let mut docs = GraphIndexSnapshot::read(
            &root,
            Some(MAIN_BRANCH),
            cfg.model_profile().max_chunk_chars,
        )
        .unwrap()
        .desired_docs;
        docs.retain(|d| d.tier == "case");
        let model = cfg.model_key();
        // The default model's smaller context can produce more than two windows.
        let mut windows = vec![vec![1., 0.]; docs[0].chunks.len()];
        assert!(windows.len() > 1);
        *windows.last_mut().unwrap() = vec![0., 1.];
        let first = NodeVectors::pack(&docs[..1], &windows).unwrap();
        index.write_batch(&model, &docs[..1], &first).unwrap();
        let partial = stamp();
        let before = discover(&points);
        assert_eq!(before.vectors, Some((1, 2)));
        assert!(before.pairs.is_empty());
        let second = NodeVectors::pack(&docs[1..], &[vec![0., 1.]]).unwrap();
        index
            .write_batch("another model", &docs[1..], &second)
            .unwrap();
        assert_eq!(discover(&points), before);
        let wrong = NodeVectors::pack(&docs[1..], &[vec![0., 1., 0.]]).unwrap();
        index.write_batch(&model, &docs[1..], &wrong).unwrap();
        assert_eq!(discover(&points), before);
        index.write_batch(&model, &docs[1..], &second).unwrap();
        assert_ne!(stamp(), partial);
        let ready = discover(&points);
        assert_eq!(ready.vectors, Some((2, 2)));
        assert_eq!(ready.pairs, [("a".to_string(), "b".to_string())]);
        let span = ready.evidence["a"]["b"].clone();
        assert!(span.start > 0);
        assert!(points[0].content[span].ends_with("迟迟未能入睡"));
        assert!(!ready.evidence.contains_key("b"));
        assert_eq!(discover(&points), ready);
        fs::write(file, source.replace("caffeine", "rainfall")).unwrap();
        vault.sync_all().unwrap();
        let mut changed = vault.organizer_graph().unwrap();
        changed[0].owned = true;
        assert_eq!(discover(&changed), before);
    }

    #[test]
    fn vectorized_cosine_keeps_odd_width_tails_and_mid_size_scans_are_exact() {
        let left = (0..385)
            .map(|i| (i as f32).sin() * 0.05)
            .collect::<Vec<_>>();
        let right = (0..385)
            .map(|i| (i as f32).cos() * 0.05)
            .collect::<Vec<_>>();
        let dot: f32 = left.iter().zip(&right).map(|(x, y)| x * y).sum();
        assert!((cosine(&left, &right) - dot).abs() < 1e-6);
        let windows: Vec<_> = (0..2048)
            .map(|node| Window {
                node,
                span: (0, 0),
                unit: Cow::Borrowed(&left[..]),
            })
            .collect();
        let mut comparisons = 0;
        visit_neighbors(&windows, &vec![None; windows.len()], |_, _| {
            comparisons += 1
        });
        assert_eq!(comparisons, windows.len() * (windows.len() - 1) / 2);
    }

    #[test]
    fn large_index_probes_bounded_neighbors_including_distant_twins() {
        let last = EXACT_WINDOWS;
        let mut windows: Vec<_> = (0..=last)
            .map(|node| {
                let mut unit = vec![0.0; 64];
                unit[node % 63 + 1] = 1.;
                Window {
                    node,
                    span: (0, 0),
                    unit: Cow::Owned(unit),
                }
            })
            .collect();
        for i in [0, last] {
            windows[i].unit.to_mut().fill(0.);
            windows[i].unit.to_mut()[0] = 1.;
        }
        let mut comparisons = 0;
        let mut found = 0;
        visit_neighbors(&windows, &vec![Some("all"); windows.len()], |a, b| {
            comparisons += 1;
            if (a.node, b.node) == (0, last) {
                found += 1;
            }
        });
        assert_eq!(found, 1);
        assert!(comparisons <= windows.len() * 8 * 12);
    }
}
