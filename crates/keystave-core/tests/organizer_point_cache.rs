//! Persistence and cancellation of the bundled organizer embedding cache.
//! No desktop runtime, credentials, original Markdown or provider required.
use std::cell::Cell;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

use keystave_core::semantic::index_organizer_points;
use rusqlite::Connection;
use tempfile::TempDir;

const CACHE: &str = ".keystave/organizer-vectors.sqlite";
type Inputs = Vec<(String, String)>;
type Rows = HashMap<String, Vec<Vec<f32>>>;

fn project() -> TempDir {
    let root = TempDir::new().unwrap();
    fs::create_dir(root.path().join(".keystave")).unwrap();
    root
}

fn points() -> Inputs {
    vec![
        ("a".into(), "缺货时采购".into()),
        ("b".into(), "A shipment takes seven days.".into()),
    ]
}

fn run(root: &Path, model: &str, width: usize, points: Inputs) -> (Rows, Vec<String>) {
    let mut requests = vec![];
    let rows = index_organizer_points(
        root,
        model,
        width,
        points,
        |text| {
            requests.push(text.to_owned());
            Ok(vec![(1..=width).map(|n| n as f32).collect()])
        },
        |_| true,
    )
    .unwrap();
    (rows, requests)
}

fn ids(root: &Path) -> Vec<String> {
    let db = Connection::open(root.join(CACHE)).unwrap();
    let mut stmt = db
        .prepare("SELECT node_id FROM node_vectors ORDER BY node_id")
        .unwrap();
    stmt.query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn fresh_and_replayed_rows_are_identical_and_edits_only_recompute_changed_points() {
    let tmp = project();
    let root = tmp.path();
    let mut input = points();
    input[0].1.push_str(&"甲".repeat(8_000));
    let (initial, calls) = run(root, "local", 3, input.clone());
    assert_eq!(calls, [input[0].1.clone(), input[1].1.clone()]);
    assert_eq!(initial.len(), 2);
    assert_eq!(initial["a"].len(), 1);
    assert!((initial["a"][0][0] - 1.0 / 14f32.sqrt()).abs() < 0.001);
    // Changing scan order or refreshing the app does not change f16 ranks.
    input.reverse();
    let (warm, calls) = run(root, "local", 3, input.clone());
    assert_eq!(initial, warm);
    assert!(calls.is_empty());
    input[1].1.push('乙');
    let (_, calls) = run(root, "local", 3, input.clone());
    assert_eq!(calls, [input[1].1.clone()]);
    input.remove(0);
    let (remaining, calls) = run(root, "local", 3, input);
    assert_eq!(remaining.len(), 1);
    assert!(calls.is_empty());
    assert_eq!(ids(root), ["a"]);
    assert!(!root.join(".keystave/vectors.sqlite").exists());
    assert!(!root.join(".keystave/source-vectors.sqlite").exists());
}

#[test]
fn model_identity_dimension_and_point_identity_are_all_part_of_cache_validity() {
    let tmp = project();
    let root = tmp.path();
    run(root, "v1", 3, points());
    let (_, calls) = run(root, "v2", 3, points());
    assert_eq!(calls.len(), 2);
    // A matching model alias alone must never authorize stale dimensions.
    let (rows, calls) = run(root, "v2", 4, points());
    assert_eq!(calls.len(), 2);
    assert!(rows.values().all(|ws| ws.len() == 1 && ws[0].len() == 4));
    let mut input = points();
    input[0].0 = "replacement".into();
    let (rows, calls) = run(root, "v2", 4, input);
    assert_eq!(calls, ["缺货时采购"]);
    assert!(rows.contains_key("replacement") && !rows.contains_key("a"));
    assert_eq!(ids(root), ["b", "replacement"]);
}

#[test]
fn hot_upgrade_during_encoding_or_before_pruning_preserves_cached_rows() {
    for prune_only in [false, true] {
        let tmp = project();
        let root = tmp.path();
        run(root, "local", 2, points());
        let config = root.join(".keystave/config.toml");
        let input = if prune_only {
            vec![points().remove(0)]
        } else {
            vec![("replacement".into(), "changed".into())]
        };
        let update = index_organizer_points(
            root,
            "local",
            2,
            input,
            |_| {
                fs::write(&config, "schema = 99\n")?;
                Ok(vec![vec![3., 4.]])
            },
            |done| {
                if prune_only && done > 0 {
                    fs::write(&config, "schema = 99\n").unwrap();
                }
                true
            },
        );
        assert_eq!(ids(root), ["a", "b"], "{update:?}");
        assert!(update.unwrap_err().to_string().contains("read-only"));
    }
}

#[test]
#[cfg(unix)] // A moved folder can leave the original SQLite writer open.
fn moved_projects_cannot_receive_stale_batches_or_pruning() {
    for replaced in [false, true] {
        for pruning in [false, true] {
            let tmp = TempDir::new().unwrap();
            let root = tmp.path().join("active");
            let moved = tmp.path().join("moved");
            fs::create_dir_all(root.join(".keystave")).unwrap();
            run(&root, "local", 2, points());
            let relocate = || {
                fs::rename(&root, &moved).unwrap();
                fs::write(moved.join(".keystave/config.toml"), "schema = 99\n").unwrap();
                if replaced {
                    fs::create_dir_all(root.join(".keystave")).unwrap();
                }
            };
            let input = if pruning {
                vec![points().remove(0)]
            } else {
                vec![("third".into(), "new".into())]
            };
            let result = index_organizer_points(
                &root,
                "local",
                2,
                input,
                |_| {
                    assert!(!pruning);
                    relocate();
                    Ok(vec![vec![1., 2.]])
                },
                |done| {
                    if pruning && done > 0 && !moved.exists() {
                        relocate();
                    }
                    true
                },
            );
            assert_eq!(ids(&moved), ["a", "b"], "{result:?}");
            assert!(result.is_err());
            assert!(!root.join(CACHE).exists());
            assert_eq!(root.exists(), replaced);
        }
    }
}

#[test]
fn cancellation_keeps_committed_batches_and_skips_pruning_until_a_successful_retry() {
    let tmp = project();
    let root = tmp.path();
    let cancelled = index_organizer_points(
        root,
        "local",
        2,
        points(),
        |_| panic!("cancelled"),
        |_| false,
    );
    assert!(cancelled.is_err());
    assert!(!root.join(CACHE).exists());

    run(root, "local", 2, points());
    let input: Inputs = (0..40)
        .map(|n| (format!("id-{n}"), format!("text {n}")))
        .collect();
    let calls = Cell::new(0);
    let err = index_organizer_points(
        root,
        "local",
        2,
        input.clone(),
        |_| {
            calls.set(calls.get() + 1);
            Ok(vec![vec![3., 4.]])
        },
        |_| calls.get() < 34,
    );
    assert!(err.is_err());
    assert_eq!(calls.get(), 34);
    let committed = ids(root);
    assert!(committed.contains(&"a".to_owned()) && committed.contains(&"b".to_owned()));
    assert!(committed.contains(&"id-31".to_owned()));
    assert!(!committed.contains(&"id-32".to_owned()));
    let (all, resumed) = run(root, "local", 2, input);
    assert_eq!(
        resumed,
        (32..40).map(|n| format!("text {n}")).collect::<Vec<_>>()
    );
    assert_eq!(all.len(), 40);
    assert_eq!(ids(root).len(), 40);
}

#[test]
fn interruptions_and_bad_outputs_never_publish_partial_or_invalid_batches() {
    let tmp = project();
    let root = tmp.path();
    let (before, _) = run(root, "local", 2, points());
    for value in [
        None,
        Some(vec![]),
        Some(vec![vec![1.]]),
        Some(vec![vec![0., 0.]]),
        Some(vec![vec![f32::NAN, 0.]]),
    ] {
        let result = index_organizer_points(
            root,
            "replacement",
            2,
            points(),
            |text| {
                if text.starts_with('A') {
                    value
                        .clone()
                        .ok_or_else(|| anyhow::anyhow!("interrupted inference"))
                } else {
                    Ok(vec![vec![0., 1.]])
                }
            },
            |_| true,
        );
        assert!(result.is_err());
        let (after, calls) = run(root, "local", 2, points());
        assert_eq!(before, after);
        assert!(calls.is_empty());
    }
}

#[test]
fn malformed_cached_rows_are_repaired_without_reencoding_healthy_neighbors() {
    let tmp = project();
    let root = tmp.path();
    let (initial, _) = run(root, "local", 2, points());
    for damaged in [
        vec![0u8; 2],
        vec![0; 4],
        vec![0, 0x7e, 0, 0],
        vec![0, 0x3c, 0, 0x3c],
    ] {
        let db = Connection::open(root.join(CACHE)).unwrap();
        db.execute(
            "UPDATE node_vectors SET vector_f16=? WHERE node_id='a'",
            [damaged],
        )
        .unwrap();
        let (restored, calls) = run(root, "local", 2, points());
        assert_eq!(calls, ["缺货时采购"]);
        assert_eq!(initial, restored);
    }
}

#[test]
fn multi_window_points_round_trip_and_repair_partial_window_damage() {
    let tmp = project();
    let root = tmp.path();
    let input = points();
    let mut calls = 0;
    let initial = index_organizer_points(
        root,
        "e5-win",
        2,
        input.clone(),
        |text| {
            calls += 1;
            if text.starts_with('A') {
                Ok(vec![vec![0., 1.]])
            } else {
                Ok(vec![vec![1., 0.], vec![0.6, 0.8]])
            }
        },
        |_| true,
    )
    .unwrap();
    assert_eq!(calls, 2);
    assert_eq!(initial["a"].len(), 2);
    assert_eq!(initial["b"].len(), 1);

    let warm = index_organizer_points(
        root,
        "e5-win",
        2,
        input.clone(),
        |_| panic!("warm multi-window cache must not re-encode"),
        |_| true,
    )
    .unwrap();
    assert_eq!(warm, initial);

    // Corrupt only the second window of point "a" -> must re-encode only "a".
    let db = Connection::open(root.join(CACHE)).unwrap();
    db.execute(
        "UPDATE node_vectors SET vector_f16=? WHERE node_id='a'",
        [vec![0u8, 0x3c, 0, 0, 0, 0, 0, 0]],
    )
    .unwrap();
    let mut repaired_ids = Vec::new();
    let restored = index_organizer_points(
        root,
        "e5-win",
        2,
        input,
        |text| {
            repaired_ids.push(text.to_owned());
            Ok(vec![vec![1., 0.], vec![0.6, 0.8]])
        },
        |_| true,
    )
    .unwrap();
    assert_eq!(repaired_ids, ["缺货时采购"]);
    assert_eq!(restored, initial);
}

#[cfg(unix)]
#[test]
fn an_untrusted_cache_symlink_is_never_followed() {
    let tmp = project();
    let other = project();
    run(other.path(), "v1", 3, points());
    std::os::unix::fs::symlink(other.path().join(CACHE), tmp.path().join(CACHE)).unwrap();
    let result = index_organizer_points(
        tmp.path(),
        "v2",
        2,
        points(),
        |_| panic!("untrusted cache"),
        |_| true,
    );
    assert!(result.is_err());
    assert!(run(other.path(), "v1", 3, points()).1.is_empty());
}
