//! Rank a bounded set of node neighbors using only the local, consented
//! graph cache. There are no provider calls during second-pass discovery.
use std::collections::HashMap;
use std::path::Path;

use super::{pair, Catalog, Scores};
use crate::graph::MAIN_BRANCH;
use crate::semantic::{
    codec::f16_to_f32, dominant_dimensions, GraphIndexSnapshot, SemanticRecallConfig, VectorIndex,
};
use crate::Result;

struct Window {
    node: usize,
    unit: Vec<f32>,
}

fn decode(blob: &[u8]) -> Option<Vec<f32>> {
    let (values, _) = blob.as_chunks::<2>();
    let unit: Vec<_> = values
        .iter()
        .map(|&v| f16_to_f32(u16::from_le_bytes(v)))
        .collect();
    // Stored windows are already normalized. Skip damaged rows, including
    // non-finite values and vectors from a different width.
    let norm: f32 = unit.iter().map(|v| v * v).sum();
    (0.99..=1.01).contains(&norm).then_some(unit)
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

fn visit_neighbors(windows: &[Window], mut visit: impl FnMut(&Window, &Window)) {
    if windows.len() <= 256 {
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
    for (i, mut js) in near.into_iter().enumerate() {
        js.sort_unstable();
        js.dedup();
        for j in js {
            visit(&windows[i], &windows[j]);
        }
    }
}

pub(super) fn merge(
    root: &Path,
    cfg: &SemanticRecallConfig,
    catalog: &Catalog<'_>,
    scores: &mut Scores,
) -> Result<(usize, usize)> {
    let total = catalog.points.len();
    let Some(index) = VectorIndex::read_only(root)? else {
        return Ok((0, total));
    };
    let model = cfg.model_key();
    let mut snap = GraphIndexSnapshot::read(root, Some(MAIN_BRANCH))?;
    snap.desired_docs
        .retain(|d| d.tier == "case" && catalog.by_id.contains_key(d.node_id.as_str()));
    let Some((dims, _)) = dominant_dimensions(&snap.desired_docs, &index.metadata()?, &model)
    else {
        return Ok((0, total));
    };
    let Some(width) = dims.checked_mul(2) else {
        return Ok((0, total));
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
            .map(decode)
            .collect::<Option<Vec<_>>>()
        else {
            continue;
        };
        indexed += 1;
        windows.extend(parts.into_iter().map(|unit| Window { node, unit }));
    }
    windows.sort_by_key(|w| w.node);

    let mut best: HashMap<_, f32> = HashMap::new();
    visit_neighbors(&windows, |a, b| {
        let key = pair(a.node, b.node);
        if !catalog.eligible(key) {
            return;
        }
        let similarity: f32 = a.unit.iter().zip(&b.unit).map(|(l, r)| l * r).sum();
        if f64::from(similarity) >= cfg.min_score {
            let top = best.entry(key).or_default();
            *top = top.max(similarity);
        }
    });

    let mut by_node = vec![Vec::new(); total];
    for (ids, similarity) in best {
        for i in [ids.0, ids.1] {
            if catalog.points[i].owned {
                by_node[i].push(((similarity * 1000.0).round() as u32, ids));
            }
        }
    }
    let mut picked = HashMap::new();
    for mut list in by_node {
        list.sort_unstable_by_key(|&(score, ids)| (std::cmp::Reverse(score), ids));
        // A large tie at the cutoff carries no discriminative evidence.
        // Never break that tie by asking the model about arbitrary peers.
        let cutoff = list.get(cfg.top_k).map_or(0, |x| x.0);
        for (score, ids) in list.into_iter().take_while(|&(score, _)| score > cutoff) {
            picked.insert(ids, score);
        }
    }
    for (ids, score) in picked {
        let rank = scores.entry(ids).or_default();
        *rank = rank.saturating_add(score / 20);
    }
    Ok((indexed, total))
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
            json!({
                "enabled_map":{SEMANTIC_RECALL_PLUGIN_ID:true},
                "settings":{SEMANTIC_RECALL_PLUGIN_ID:{
                    "indexSourcesConsent":{(root.canonicalize().unwrap().to_str().unwrap()):true}
                }}
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            root.join(".keystave/plugin-state.json"),
            json!({
                "settings":{SEMANTIC_RECALL_PLUGIN_ID:{"indexSources":true}}
            })
            .to_string(),
        )
        .unwrap();
        let mut points = vault.organizer_graph().unwrap();
        points[0].owned = true;
        let discover = |nodes: &[_]| {
            organizer_pairs(&root, &home, nodes, &BTreeMap::new(), |_, _| false).unwrap()
        };
        let stamp = || organizer_vector_stamp(&root, &home).unwrap();
        assert_eq!(discover(&points).vectors, Some((0, 2)));
        let mut index = VectorIndex::open(&root).unwrap();
        let mut docs = GraphIndexSnapshot::read(&root, Some(MAIN_BRANCH))
            .unwrap()
            .desired_docs;
        docs.retain(|d| d.tier == "case");
        let cfg = load_semantic_config(&home, Some(&root));
        let model = cfg.model_key();
        let first = NodeVectors::pack(&docs[..1], &[vec![1., 0.], vec![0., 1.]]).unwrap();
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
        assert_eq!(discover(&points), ready);
        fs::write(file, source.replace("caffeine", "rainfall")).unwrap();
        vault.sync_all().unwrap();
        let mut changed = vault.organizer_graph().unwrap();
        changed[0].owned = true;
        assert_eq!(discover(&changed), before);
    }

    #[test]
    fn large_index_probes_bounded_neighbors_including_distant_twins() {
        let mut windows: Vec<_> = (0..2048)
            .map(|node| {
                let mut unit = vec![0.0; 64];
                unit[node % 63 + 1] = 1.;
                Window { node, unit }
            })
            .collect();
        for i in [0, 2047] {
            windows[i].unit.fill(0.);
            windows[i].unit[0] = 1.;
        }
        let mut comparisons = 0;
        let mut found = 0;
        visit_neighbors(&windows, |a, b| {
            comparisons += 1;
            if (a.node, b.node) == (0, 2047) {
                found += 1;
            }
        });
        assert_eq!(found, 1);
        assert!(comparisons <= windows.len() * 8 * 12);
    }
}
