use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use keystave_core::{
    parse_case_markdown, vault::source_line_bounds, InvalidateRequest, ModeSchema, NodeClass,
    RecallRequest, UnclassifiedKindUse, Vault,
};
use serde::Deserialize;
use tempfile::TempDir;

#[derive(Debug, Deserialize)]
struct DatasetManifest {
    schema_version: u32,
    datasets: Vec<DatasetEntry>,
}

#[derive(Debug, Deserialize)]
struct DatasetEntry {
    id: String,
    mode: String,
    sample: CitationSample,
    expected: ExpectedStats,
}

#[derive(Debug, Deserialize)]
struct CitationSample {
    node_id: String,
    excerpt: String,
}

#[derive(Debug, Deserialize)]
struct ExpectedStats {
    total_cases: usize,
    source_files: usize,
    total_principles: usize,
    active_nodes: usize,
    falsified_nodes: usize,
    stale_nodes: usize,
    total_edges: usize,
    #[serde(default)]
    unclassified_kinds: Vec<UnclassifiedKindUse>,
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates/")
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn datasets_root() -> PathBuf {
    repo_root().join("tests").join("datasets")
}

fn copy_md_dir(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).expect("create tier dir");
    if !src.is_dir() {
        return;
    }
    let mut entries: Vec<_> = fs::read_dir(src)
        .expect("read tier dir")
        .filter_map(|e| e.ok())
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("md") {
            fs::copy(&path, dst.join(entry.file_name())).expect("copy md file");
        }
    }
}

fn open_seeded_dataset(dataset_id: &str) -> (TempDir, Vault) {
    let tmp = TempDir::new().expect("tempdir");
    let root = tmp.path();
    let vault = Vault::init_bare(root).expect("init_bare");
    drop(vault);

    // Remove the empty starter principle file so the dataset's exact principles are tested.
    let _ = fs::remove_file(
        root.join(".keystave")
            .join("principles")
            .join("core-principles.md"),
    );
    for stale_db in ["graph.sqlite", "graph.sqlite-wal", "graph.sqlite-shm"] {
        let _ = fs::remove_file(root.join(".keystave").join(stale_db));
    }

    let ds_dir = datasets_root().join(dataset_id);
    assert!(
        ds_dir.is_dir(),
        "dataset directory missing: {}",
        ds_dir.display()
    );

    let custom_modes = ds_dir.join("modes");
    if custom_modes.is_dir() {
        for entry in fs::read_dir(&custom_modes).expect("read modes").flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) == Some("yml") {
                fs::copy(
                    &p,
                    root.join(".keystave").join("modes").join(entry.file_name()),
                )
                .expect("copy custom mode");
            }
        }
    }

    fs::copy(
        ds_dir.join("project.json"),
        root.join(".keystave").join("project.json"),
    )
    .expect("copy project.json");

    copy_md_dir(&ds_dir.join("cases"), &root.join(".keystave").join("cases"));
    copy_md_dir(
        &ds_dir.join("principles"),
        &root.join(".keystave").join("principles"),
    );
    copy_md_dir(&ds_dir.join("sources"), root);

    let mut vault = Vault::open(root).expect("open dataset vault");
    vault.sync_all().expect("sync_all");
    (tmp, vault)
}

fn snapshot_all_markdown_bytes(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut map = BTreeMap::new();
    for (label, dir) in [
        ("cases", root.join(".keystave").join("cases")),
        ("principles", root.join(".keystave").join("principles")),
        ("sources", root.to_path_buf()),
    ] {
        if !dir.is_dir() {
            continue;
        }
        for entry in fs::read_dir(&dir).expect("read dir").flatten() {
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("md") {
                let name = entry.file_name().to_string_lossy().into_owned();
                map.insert(format!("{label}/{name}"), fs::read(&path).expect("read md"));
            }
        }
    }
    map
}

fn source_passage(files: &BTreeMap<String, Vec<u8>>, source: &str, id: &str) -> String {
    let anchor = source.split_once(" \"").map_or(source, |(s, _)| s);
    let (path, range) = anchor
        .split_once('#')
        .map_or((anchor, None), |(path, range)| (path, Some(range)));
    let bytes = files
        .get(path)
        .filter(|_| path.starts_with("sources/"))
        .unwrap_or_else(|| panic!("{id}: missing source {path}"));
    let text = std::str::from_utf8(bytes).unwrap();
    let Some(range) = range else {
        return text.to_owned();
    };
    let lines: Vec<_> = text.lines().collect();
    let (start, end) =
        source_line_bounds(range, lines.len()).unwrap_or_else(|e| panic!("{id}: {source}: {e}"));
    lines[start - 1..end].join("\n")
}

fn check_dataset_graph(entry: &DatasetEntry, vault: &Vault, files: &BTreeMap<String, Vec<u8>>) {
    let id = entry.id.as_str();
    let graph = vault
        .recall(&RecallRequest {
            include_folded: true,
            ..Default::default()
        })
        .unwrap();
    // Recall omits dangling edges, even when the raw overview count still matches.
    assert_eq!(graph.edges.len(), entry.expected.total_edges, "{id}");
    let nodes: BTreeMap<_, _> = graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    for edge in &graph.edges {
        if edge.relation == "CAUSES" {
            let from = nodes[edge.source_id.as_str()];
            let to = nodes[edge.target_id.as_str()];
            if let (Some(a), Some(b)) = (&from.event_time, &to.event_time) {
                assert!(a <= b, "{id}: #{} occurs after #{}", from.id, to.id);
            }
        }
    }
    let mut sample_found = false;
    for node in &graph.nodes {
        // A bare negative edge changes the live graph but cannot date a timeline transition.
        if node.status == "falsified" {
            let date = node
                .invalidated_at
                .as_ref()
                .unwrap_or_else(|| panic!("{id}: #{} needs a dated falsification", node.id));
            assert!(
                node.event_time.as_ref().is_none_or(|event| date >= event),
                "{id}: #{} invalidated before the event",
                node.id
            );
        }
        for (index, source) in node.sources.iter().enumerate() {
            let passage = source_passage(files, source, id);
            assert!(!passage.trim().is_empty(), "{id}: empty citation {source}");
            // The desktop scenario follows the first citation on this node.
            if node.id == entry.sample.node_id && index == 0 {
                let excerpt = entry.sample.excerpt.trim();
                assert!(
                    !excerpt.is_empty() && passage.contains(excerpt),
                    "{id}: missing {excerpt:?} in {source}"
                );
                sample_found = true;
            }
        }
    }
    assert!(sample_found, "{id}: missing sample {:?}", entry.sample);
}

#[test]
fn all_datasets_match_manifest_and_rebuild_deterministically() {
    let manifest_raw =
        fs::read_to_string(datasets_root().join("manifest.json")).expect("read manifest.json");
    let manifest: DatasetManifest = serde_json::from_str(&manifest_raw).expect("parse manifest");
    assert_eq!(manifest.schema_version, 1);
    let ids: BTreeSet<_> = manifest.datasets.iter().map(|d| d.id.as_str()).collect();
    assert_eq!(ids.len(), manifest.datasets.len(), "duplicate dataset ID");
    assert!(ids.len() >= 16, "expected at least 16 distinct datasets");

    for entry in &manifest.datasets {
        let (tmp, mut vault) = open_seeded_dataset(&entry.id);
        let root = tmp.path();
        assert!(
            ModeSchema::is_known(root, &entry.mode),
            "dataset {} project mode '{}' must be known",
            entry.id,
            entry.mode
        );

        let before_md = snapshot_all_markdown_bytes(root);
        let source_count = keystave_core::scan_source_tree(root)
            .expect("scan source tree")
            .files
            .len();
        assert_eq!(
            source_count, entry.expected.source_files,
            "{}: source file count mismatch",
            entry.id
        );

        let ov = vault.overview().expect("overview after sync_all");
        assert_eq!(
            ov.active_mode.as_deref(),
            Some(entry.mode.as_str()),
            "{}",
            entry.id
        );
        check_dataset_graph(entry, &vault, &before_md);
        assert_eq!(
            ov.total_cases, entry.expected.total_cases,
            "{}: total_cases",
            entry.id
        );
        assert_eq!(
            ov.total_principles, entry.expected.total_principles,
            "{}: total_principles",
            entry.id
        );
        assert_eq!(
            ov.active_nodes, entry.expected.active_nodes,
            "{}: active_nodes",
            entry.id
        );
        assert_eq!(
            ov.falsified_nodes, entry.expected.falsified_nodes,
            "{}: falsified_nodes",
            entry.id
        );
        assert_eq!(
            ov.stale_nodes, entry.expected.stale_nodes,
            "{}: stale_nodes",
            entry.id
        );
        assert_eq!(
            ov.total_edges, entry.expected.total_edges,
            "{}: total_edges",
            entry.id
        );
        assert_eq!(
            ov.unclassified_kinds, entry.expected.unclassified_kinds,
            "{}: unclassified_kinds",
            entry.id
        );

        // Cold rebuild twice must produce identical snapshot hash and never touch Markdown files.
        let r1 = vault.rebuild().expect("first rebuild");
        let r2 = vault.rebuild().expect("second rebuild");
        assert_eq!(
            r1.snapshot_hash, r2.snapshot_hash,
            "{}: deterministic rebuild hash",
            entry.id
        );
        let ov_rebuilt = vault.overview().expect("overview after rebuild");
        assert_eq!(ov_rebuilt.active_nodes, entry.expected.active_nodes);
        assert_eq!(ov_rebuilt.falsified_nodes, entry.expected.falsified_nodes);
        assert_eq!(ov_rebuilt.stale_nodes, entry.expected.stale_nodes);
        assert_eq!(ov_rebuilt.total_edges, entry.expected.total_edges);
        assert_eq!(
            snapshot_all_markdown_bytes(root),
            before_md,
            "{}: sync and rebuild must keep Markdown byte-exact",
            entry.id
        );
    }
}

#[test]
fn showcase_projects_keep_all_classes_and_working_cross_case_dependencies_after_reopen() {
    for (id, downstream, upstream) in [
        ("proj-atlas-growth", "d-451", "d-402"),
        ("proj-mobile-platform", "d-402", "d-401"),
        ("proj-orion-lore", "po-801", "fo-701"),
        ("proj-supply-chain", "o-512", "d-401"),
        ("proj-night-shift", "ns-206", "ns-107"),
        ("proj-ferry-archive", "wf-304", "wf-205"),
        ("proj-study-circle", "sc-303", "sc-205"),
        ("proj-courtyard", "cy-404", "cy-305"),
    ] {
        let (tmp, vault) = open_seeded_dataset(id);
        drop(vault);
        let vault = Vault::open(tmp.path()).expect("reopen showcase");
        let inventory = vault.source_inventory_summary(1).unwrap();
        assert_eq!(
            inventory.unextracted_sources, 1,
            "{id}: keep one follow-up note for extraction"
        );
        let findings = vault.lint_findings("main").unwrap();
        assert!(findings.is_empty(), "{id}: {findings:?}");
        let graph = vault
            .recall(&RecallRequest {
                include_folded: true,
                ..Default::default()
            })
            .unwrap();
        let mut classes: BTreeSet<_> = graph.nodes.iter().map(|n| n.class).collect();
        if !graph.matched_principles.is_empty() {
            classes.insert(NodeClass::Principle);
        }
        assert_eq!(classes, BTreeSet::from(NodeClass::AUTHORED_CLASSES), "{id}");
        let target = graph
            .nodes
            .iter()
            .find(|node| node.id == downstream)
            .unwrap();
        assert_eq!(target.status, "active", "{id}: #{downstream}");
        let grounds = vault.db().grounds_of("main", downstream).unwrap();
        assert!(
            grounds
                .iter()
                .any(|g| g.id == upstream && g.case_id != target.case_id && g.status == "active"),
            "{id}: #{downstream} must remain grounded in #{upstream}"
        );
    }
}

#[test]
fn venture_bitemporal_dataset_respects_recorded_at_vs_event_time_visibility() {
    let (_tmp, vault) = open_seeded_dataset("ds-venture-bitemporal");

    // `#v-102` happened `@2026-02-10` but was only recorded `@2026-05-20`.
    // At `2026-03-15`, the vault did NOT know `#v-102` yet, and `#v-401` was still active.
    let march = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-cobalt-supplier-hedge".to_string()],
            as_of_time: Some("2026-03-15".to_string()),
            ..Default::default()
        })
        .expect("march recall");
    let march_ids: Vec<&str> = march.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(march_ids.contains(&"v-101"));
    assert!(march_ids.contains(&"v-201"));
    assert!(march
        .nodes
        .iter()
        .any(|n| n.id == "v-401" && n.status == "active"));
    assert!(
        !march_ids.contains(&"v-102"),
        "backfilled node recorded @2026-05-20 must not leak into 2026-03-15 view: {march_ids:?}"
    );
    assert!(!march_ids.contains(&"v-402"));

    // At `2026-06-01`, both `#v-102` and `#v-402` are visible in the vault's timeline.
    let june = vault
        .recall(&RecallRequest {
            case_ids: vec!["2026-cobalt-supplier-hedge".to_string()],
            as_of_time: Some("2026-06-01".to_string()),
            ..Default::default()
        })
        .expect("june recall");
    let june_ids: Vec<&str> = june.nodes.iter().map(|n| n.id.as_str()).collect();
    assert!(june_ids.contains(&"v-102"));
    assert!(june_ids.contains(&"v-402"));
    assert!(june
        .nodes
        .iter()
        .any(|n| n.id == "v-401" && n.status == "falsified"));
}

#[test]
fn adr_incident_revalidated_firewall_and_research_cross_case_cascade_with_undo() {
    // 1. `ds-adr-incident`: `#d-401` is `(revalidated @2026-09-12)`, keeping `#d-401` and `#d-402` active
    //    while `#w-301` (unrevalidated sibling under `#h-201`) stays `stale`.
    let (_adr_tmp, adr_vault) = open_seeded_dataset("ds-adr-incident");
    let adr_recall = adr_vault
        .recall(&RecallRequest {
            case_ids: vec!["adr-201-wal-checkpoint-storm".to_string()],
            ..Default::default()
        })
        .expect("adr recall");
    let status_of = |id: &str| {
        adr_recall
            .nodes
            .iter()
            .find(|n| n.id == id)
            .map(|n| n.status.as_str())
    };
    assert_eq!(status_of("d-401"), Some("active"));
    assert_eq!(status_of("d-402"), Some("active"));
    // Explicit case recall surfaces falsified/stale lessons so agents avoid repeating disproven paths.
    assert_eq!(status_of("h-201"), Some("falsified"));
    assert_eq!(status_of("w-301"), Some("stale"));

    // 2. `ds-research-forensics`: invalidating `#r-201` in `01-prior-art-dossier` cascades `stale`
    //    across case files to `#r-401` and `#r-402` in `02-licensing-verdict`, and undo restores bytes.
    let (res_tmp, mut res_vault) = open_seeded_dataset("ds-research-forensics");
    let dossier_path = res_tmp
        .path()
        .join(".keystave/cases/01-prior-art-dossier.md");
    let original_dossier = fs::read(&dossier_path).expect("read original dossier");

    let inv = res_vault
        .invalidate(
            &InvalidateRequest {
                case_id: "01-prior-art-dossier".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#r-201".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("2026-07-25".to_string()),
            },
            "test",
        )
        .expect("invalidate r-201");
    assert!(inv.stale_downstream_nodes.contains(&"r-301".to_string()));
    assert!(inv.stale_downstream_nodes.contains(&"r-401".to_string()));
    assert!(inv.stale_downstream_nodes.contains(&"r-402".to_string()));
    assert_eq!(res_vault.overview().unwrap().stale_nodes, 3);

    res_vault.undo().expect("undo invalidation");
    assert_eq!(fs::read(&dossier_path).unwrap(), original_dossier);
    assert_eq!(res_vault.overview().unwrap().stale_nodes, 0);

    // Deleting a case that holds a falsified node also resets cross-case `stale` dependents.
    res_vault
        .invalidate(
            &InvalidateRequest {
                case_id: "01-prior-art-dossier".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#r-201".to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some("2026-07-25".to_string()),
            },
            "test",
        )
        .expect("re-invalidate r-201");
    assert_eq!(res_vault.overview().unwrap().stale_nodes, 3);
    fs::remove_file(&dossier_path).expect("remove dossier");
    res_vault.sync_all().expect("sync after delete");
    assert_eq!(res_vault.overview().unwrap().stale_nodes, 0);
}

#[test]
fn universal_custom_tags_and_knowledge_fts_recall_work_end_to_end() {
    let (uni_tmp, uni_vault) = open_seeded_dataset("ds-universal-custom");
    let raw = fs::read_to_string(
        uni_tmp
            .path()
            .join(".keystave/cases/2026-sleep-and-metabolism.md"),
    )
    .unwrap();
    let parsed = parse_case_markdown(&raw).expect("parse universal case");
    let schema = ModeSchema::load_from_vault(uni_tmp.path(), "universal_core").unwrap();

    let by_id: BTreeMap<&str, _> = parsed.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    assert_eq!(
        by_id["u-101"].effective_event_time().as_deref(),
        Some("2026-03-18")
    );
    assert_eq!(
        by_id["u-301"].effective_event_time().as_deref(),
        Some("2026-05-09")
    );
    assert_eq!(
        by_id["u-402"].effective_event_time().as_deref(),
        Some("2026-08")
    );
    assert_eq!(by_id["u-501"].effective_event_time(), None);

    assert_eq!(
        schema.resolve_kind(&by_id["u-101"].kind).class,
        NodeClass::Evidence
    );
    assert_eq!(
        schema.resolve_kind(&by_id["u-201"].kind).class,
        NodeClass::Claim
    );
    assert_eq!(
        schema.resolve_kind(&by_id["u-301"].kind).class,
        NodeClass::Unclassified
    );
    assert_eq!(
        schema.resolve_kind(&by_id["u-401"].kind).class,
        NodeClass::Unclassified
    );
    assert_eq!(
        schema.resolve_kind(&by_id["u-402"].kind).class,
        NodeClass::Decision
    );
    assert_eq!(
        schema.resolve_kind(&by_id["u-501"].kind).class,
        NodeClass::Unclassified
    );

    let uni_ov = uni_vault.overview().unwrap();
    assert_eq!(uni_ov.unclassified_kinds.len(), 3);
    let (_know_tmp, mut know_vault) = open_seeded_dataset("ds-knowledge-dialectic");
    let fts = know_vault
        .recall(&RecallRequest {
            query: Some("贝叶斯".to_string()),
            include_principles: true,
            ..Default::default()
        })
        .expect("CJK trigram recall");
    assert!(fts.nodes.iter().any(|n| n.id == "k-102" || n.id == "k-201"));
    assert!(fts
        .matched_principles
        .iter()
        .any(|p| p.id == "prin-know-01"));

    // Second `sync_all` with zero-entry `principles/open-questions.md` is a clean hash-equal no-op.
    let synced = know_vault.sync_all().expect("second sync_all");
    assert_eq!(synced, (0, 0));
}
