use std::path::Path;

use keystave_core::{
    InvalidateRequest, UpsertCaseRequest, UpsertNodeInput, Vault, ViewportDimension,
};
use keystave_renderer::WorkbenchController;
use tempfile::TempDir;

#[test]
fn m3_exit_gate_1_120fps_rigid_sync_300_nodes_500_edges() {
    let tmp = TempDir::new().expect("tempdir");
    let mut vault = Vault::init(tmp.path()).expect("init vault");

    // Populate ~300 Chinese nodes and >= 500 polarized edges
    let mut nodes = Vec::with_capacity(300);
    for i in 0..300 {
        let id = format!("f-{i:03}");
        let causes = if i >= 1 {
            vec![format!("#f-{:03}", i - 1)]
        } else {
            vec![]
        };
        let supports = if i >= 2 {
            vec![format!("#f-{:03}", i - 2)]
        } else {
            vec![]
        };

        let day = 1 + (i % 25);
        let rec_date = if i < 150 {
            format!("2026-06-{day:02}")
        } else {
            format!("2026-07-{day:02}")
        };

        nodes.push(UpsertNodeInput {
            id,
            node_type: if i % 5 == 0 {
                "decision".to_string()
            } else if i % 3 == 0 {
                "note".to_string()
            } else {
                "fact".to_string()
            },
            event_time: Some(rec_date.clone()),
            entities: vec![format!("实体{}", i % 6)],
            is_folded: Some(false),
            recorded_at: Some(rec_date),
            invalidated_at: None,
            content: format!("中文案卷节点 #{i:03}：多维时空沙盘高帧率渲染测试卡片"),
            causes,
            supports,
            depends_on: vec![],
            links: vec![],
            falsifies: vec![],
            supersedes: vec![],
            sources: vec![],
        });
    }

    vault
        .upsert(
            &UpsertCaseRequest {
                case_id: "massive-benchmark-case".to_string(),
                case_meta: None,
                branch_id: "main".to_string(),
                section_heading: Some("300 Nodes & 500+ Edges Benchmark".to_string()),
                nodes,
            },
            "m3-bench",
        )
        .expect("upsert 300 nodes");

    // Invalidate #f-010 on 2026-07-20 via #f-200 so we can test Bi-Temporal Time-Travel Scrubber restoration
    vault
        .invalidate(
            &InvalidateRequest {
                case_id: "massive-benchmark-case".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#f-010".to_string(),
                falsified_by_node_id: Some("#f-200".to_string()),
                invalidated_at: Some("2026-07-20".to_string()),
            },
            "m3-bench",
        )
        .expect("invalidate f-010");

    let mut wb = WorkbenchController::new(vault, 1920, 1080).expect("init workbench controller");
    assert!(
        wb.current_scene.nodes.len() >= 300,
        "Expected >= 300 nodes, got {}",
        wb.current_scene.nodes.len()
    );
    assert!(
        wb.current_scene.edges.len() >= 500,
        "Expected >= 500 edges, got {}",
        wb.current_scene.edges.len()
    );

    // Morph 2.5D -> 3D while the host-side scene step (camera + scrubber counts, no rendering;
    // the webview draws the canvas) stays within a 120fps budget (< 8,333µs).
    wb.set_viewport_dimension(ViewportDimension::D3)
        .expect("switch to 3D");

    let mut total_frame_micros = 0u128;
    let frames = 30usize;
    for _ in 0..frames {
        let telemetry = wb.step_frame(1.0 / 120.0).expect("step frame");
        assert_eq!(telemetry.node_count, wb.current_scene.nodes.len());
        total_frame_micros += telemetry.frame_time_micros;
    }

    // After 30 frames at 120fps (250ms < 300ms), camera morphing must be settled!
    assert!(
        wb.view.camera.is_morph_settled(),
        "Camera morphing must settle within <300ms"
    );

    let avg_frame_micros = total_frame_micros / (frames as u128);
    assert!(
        avg_frame_micros < 8_333,
        "Expected 120fps (<8333µs/frame), got {avg_frame_micros}µs"
    );

    // Verify Bi-Temporal Time-Travel Scrubber restores #f-010 when scrubbed back to 2026-06-30
    let historical_frame = wb
        .set_scrubber_timestamp(Some("2026-06-30".to_string()))
        .expect("scrub to 2026-06-30");
    assert!(
        historical_frame.restored_falsified_nodes_at_scrubber >= 1,
        "Scrubbing to 2026-06-30 must restore f-010 (invalidated later on 2026-07-20)"
    );
    assert!(
        historical_frame.active_visible_nodes_at_scrubber < wb.current_scene.nodes.len(),
        "Future July nodes must be hidden when scrubbed to 2026-06-30"
    );

    // Highlight @实体0 thread ribbon
    let entity_frame = wb
        .highlight_entity_thread(Some("实体0".to_string()))
        .expect("highlight entity thread");
    assert!(entity_frame.frame_time_micros < 8_333);
}

#[test]
fn m3_exit_gate_2_dual_end_live_growth_under_100ms() {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let mut wb = WorkbenchController::new(vault, 1280, 720).expect("init workbench");

    // Simulate external MCP (`cc`) writing a new node into the sample case on disk
    let mut external_vault = Vault::open(tmp.path()).expect("open external vault");
    let sample_case_id = external_vault.overview().unwrap().cases[0].case_id.clone();

    let external_upsert = external_vault
        .upsert(
            &UpsertCaseRequest {
                case_id: sample_case_id.clone(),
                case_meta: None,
                branch_id: "main".to_string(),
                section_heading: Some("External MCP Live Write".to_string()),
                nodes: vec![UpsertNodeInput {
                    id: "d-999".to_string(),
                    node_type: "decision".to_string(),
                    event_time: Some("2026-10-15".to_string()),
                    entities: vec!["合伙人A".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-10-15".to_string()),
                    invalidated_at: None,
                    content: "外部 Claude Code 通过 MCP 实时写入的新决策节点".to_string(),
                    causes: vec![],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                    sources: vec![],
                }],
            },
            "mcp-cc",
        )
        .expect("external mcp upsert");

    let growth = wb
        .sync_external_file_and_grow(Path::new(&external_upsert.file_path))
        .expect("sync external file and grow");
    assert!(
        growth
            .newly_grown_node_ids
            .iter()
            .any(|id| id.trim_start_matches('#') == "d-999"),
        "Expected newly grown node d-999, got {:?}",
        growth.newly_grown_node_ids
    );
    assert!(
        growth.total_elapsed_micros < 100_000,
        "Dual-end live growth must complete in <100ms (100,000µs), took {}µs",
        growth.total_elapsed_micros
    );

    // Also test built-in Cmd+K dump & one-click Undo refresh
    let dump_res = wb
        .submit_cmd_k_dump(
            Some(sample_case_id.clone()),
            "2026-10-15 和 @合伙人A 复盘后决定启动自动对账网关。",
        )
        .expect("cmd+k dump");
    assert!(!dump_res.upsert.upserted_node_ids.is_empty());

    let undo_res = wb
        .undo_last_mutation(Some(dump_res.upsert.mutation_id))
        .expect("undo last mutation");
    assert_eq!(undo_res.undo.case_id, sample_case_id);
}

#[test]
fn m3_exit_gate_3_realtime_theme_switching_under_16ms() {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let mut wb = WorkbenchController::new(vault, 1280, 720).expect("init workbench");

    let theme_ids: Vec<String> = wb
        .canvas_themes
        .themes
        .iter()
        .map(|t| t.id.clone())
        .collect();
    assert_eq!(
        theme_ids,
        ["studio", "cosmos", "sky", "metropolis", "oasis"]
    );
    for theme_id in theme_ids.iter().skip(1).chain(theme_ids.first()) {
        let sw = wb.set_visual_theme(theme_id).expect("switch theme");
        assert_eq!(&sw.frame.active_theme_id, theme_id);
        assert!(
            sw.total_frame_micros < 16_000,
            "Theme switch to {theme_id} must finish in <16ms (16,000µs), took {}µs",
            sw.total_frame_micros
        );
    }
}

#[test]
fn theme_choice_survives_restart_and_project_switch() {
    let ws = TempDir::new().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let primary_dir = ws.path().join("proj-primary");
    let vault = Vault::init(&primary_dir).expect("init vault");
    let mut wb = WorkbenchController::new_with_home(ks_home.clone(), Some(vault), 640, 360)
        .expect("init workbench");

    wb.set_visual_theme("oasis").expect("switch theme");
    assert_eq!(
        Vault::read_default_theme_from_ks_dir(&ks_home).as_deref(),
        Some("oasis")
    );

    // The workspace-wide choice lives in `ks_home`, even while a second project is active.
    let sub_root = ws.path().join("proj-theme-qa");
    wb.open_or_init_project_directory(
        &sub_root,
        Some("Theme QA"),
        Some("decision_os"),
        None,
        false,
    )
    .expect("open second project");
    wb.set_visual_theme("sky")
        .expect("switch theme in second project");
    assert_eq!(
        Vault::read_default_theme_from_ks_dir(&ks_home).as_deref(),
        Some("sky")
    );
    let sub = Vault::open(&sub_root).expect("open second project");
    assert_eq!(sub.config().vault.default_theme, "studio");
    drop(wb);

    let restarted = WorkbenchController::new_with_home(
        ks_home,
        Some(Vault::open(&primary_dir).expect("reopen")),
        640,
        360,
    )
    .expect("restart workbench");
    assert_eq!(restarted.view.theme.id, "sky");
}

#[test]
fn former_theme_ids_select_the_renamed_themes() {
    let tmp = TempDir::new().expect("tempdir");
    Vault::init(tmp.path()).expect("init vault");
    // A config written before the rename keeps its theme.
    Vault::write_default_theme_to_root(tmp.path(), "glass").expect("write old id");
    let mut wb = WorkbenchController::new(Vault::open(tmp.path()).expect("open"), 640, 360)
        .expect("init workbench");
    assert_eq!(wb.view.theme.id, "sky");

    let sw = wb.set_visual_theme("terrain").expect("switch by former id");
    assert_eq!(sw.theme_id, "oasis");
    assert_eq!(sw.frame.active_theme_id, "oasis");
    let reopened = Vault::open(tmp.path()).expect("reopen vault");
    assert_eq!(
        reopened.config().vault.default_theme,
        "oasis",
        "the next save stores the current id"
    );
}

#[test]
fn vault_canvas_themes_load_live_and_unknown_ids_are_rejected() {
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let themes_dir = tmp.path().join(".keystave").join("themes");
    assert!(themes_dir.is_dir(), "init still creates the themes folder");
    assert_eq!(
        std::fs::read_dir(&themes_dir).expect("themes dir").count(),
        0,
        "but writes no files"
    );
    let mut wb = WorkbenchController::new(vault, 640, 360).expect("init workbench");
    assert!(wb.set_visual_theme("my-night").is_err());

    let night = |accent: &str, name: &str| {
        format!(
            "schema: 1\nid: my-night\nextends: maquette\nname: {name}\ntokens:\n  accent.primary: \"{accent}\"\n"
        )
    };
    std::fs::write(themes_dir.join("my-night.yml"), night("#7AA2F7", "Night"))
        .expect("write theme");
    let snap = wb.snapshot_state().expect("snapshot");
    let night_theme = snap
        .canvas_theme_catalog
        .themes
        .last()
        .expect("vault theme");
    assert_eq!(night_theme.id, "my-night");
    assert!(snap.canvas_theme_catalog.diagnostics.is_empty());

    wb.set_visual_theme("my-night")
        .expect("switch to the vault theme");
    let edge_before = wb.view.theme.positive_edge_color;

    // An edit to the active theme's file reaches the scene view on the next snapshot.
    std::fs::write(
        themes_dir.join("my-night.yml"),
        night("#8BB4FF", "Night two"),
    )
    .expect("edit theme");
    let snap = wb.snapshot_state().expect("snapshot after edit");
    assert_eq!(snap.active_theme_id, "my-night");
    assert_ne!(wb.view.theme.positive_edge_color, edge_before);
    assert_eq!(
        snap.canvas_theme_catalog
            .themes
            .last()
            .map(|t| t.name.en.as_str()),
        Some("Night two")
    );

    // A broken edit is reported and the canvas falls back to the default theme.
    std::fs::write(themes_dir.join("my-night.yml"), "schema: 1\nid: my-night\n")
        .expect("break theme");
    let snap = wb.snapshot_state().expect("snapshot after break");
    assert_eq!(snap.active_theme_id, "studio");
    assert!(snap
        .canvas_theme_catalog
        .diagnostics
        .iter()
        .any(|d| d.theme_id == "my-night"));

    // The persisted choice survives a restart once the file is valid again.
    std::fs::write(themes_dir.join("my-night.yml"), night("#7AA2F7", "Night")).expect("fix theme");
    wb.snapshot_state().expect("snapshot after fix");
    wb.set_visual_theme("my-night").expect("switch back");
    drop(wb);
    let restarted = WorkbenchController::new(Vault::open(tmp.path()).expect("reopen"), 640, 360)
        .expect("restart workbench");
    assert_eq!(restarted.view.theme.id, "my-night");
}

/// The desktop host must start without a usable GPU adapter and hold no GPU resources in
/// lightweight mode: the canvas renders in the webview, so this crate never depends on wgpu.
#[test]
fn m3_exit_gate_4_the_host_holds_no_gpu() {
    let manifest = include_str!("../Cargo.toml");
    for gpu_crate in ["wgpu", "pollster", "bytemuck"] {
        assert!(
            !manifest.contains(gpu_crate),
            "keystave-renderer must not depend on {gpu_crate}"
        );
    }
    let tmp = TempDir::new().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("init vault");
    let mut wb = WorkbenchController::new(vault, 640, 360).expect("controller without a GPU");
    let snap = wb.snapshot_state().expect("snapshot");
    assert_eq!(snap.latest_frame.node_count, wb.current_scene.nodes.len());
}
