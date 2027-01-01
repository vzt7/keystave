use super::types::retained_api_key;
use super::*;
use keystave_core::RouterSection;

fn router(provider: &str, base_url: &str, api_key: &str) -> RouterSection {
    RouterSection {
        enabled: true,
        provider: provider.into(),
        base_url: base_url.into(),
        api_key: api_key.into(),
        ..RouterSection::default()
    }
}

#[test]
fn router_view_masks_the_key() {
    let view = ByokRouterView::from(&router(
        "openai",
        "https://api.openai.com/v1",
        "sk-live-AbCd\"<>9z",
    ));
    assert!(view.api_key_set);
    // Zero characters of the stored key enter snapshots.
    assert_eq!(view.api_key_hint, "");
    let json = serde_json::to_string(&view).expect("json");
    assert!(!json.contains("sk-live"));
    assert!(!json.contains("9z"));
    assert!(!json.contains("\"api_key\""));

    assert!(view.api_key_available);

    let empty = ByokRouterView::from(&router("ollama", "http://127.0.0.1:11434/v1", ""));
    assert!(!empty.api_key_set);
    assert!(!empty.api_key_available);

    // An `api_key_env` variable that is set makes a key available without storing it.
    let env_only = RouterSection {
        api_key_env: "PATH".into(),
        ..router("openai", "https://api.openai.com/v1", "")
    };
    let env_view = ByokRouterView::from(&env_only);
    assert!(!env_view.api_key_set && env_view.api_key_available);
    assert_eq!(empty.api_key_hint, "");
}

#[test]
fn disabled_router_view_clears_legacy_chat_models() {
    let view = ByokRouterView::from(&RouterSection {
        enabled: false,
        model: "legacy-cloud-model".into(),
        models: vec!["legacy-cloud-model".into()],
        ..RouterSection::default()
    });
    assert!(view.model.is_empty());
    assert!(view.models.is_empty());
}

#[test]
fn local_setup_never_invents_a_chat_model() {
    let home = tempfile::tempdir().unwrap();
    let mut wb =
        WorkbenchController::new_with_home(home.path().to_owned(), None, 320, 240).unwrap();
    for (enabled, model) in [(true, ""), (true, "chosen"), (false, "chosen")] {
        wb.configure_byok_provider(
            "global",
            false,
            enabled,
            "ollama",
            model,
            vec![model.into()],
            "http://127.0.0.1:11434/v1",
            None,
            None,
        )
        .unwrap();
        let saved = wb.effective_router_config();
        let configured = enabled && !model.is_empty();
        assert_eq!(wb.resolve_byok_snapshot().byok_configured, configured);
        assert_eq!(saved.model, if configured { model } else { "" });
        assert_eq!(saved.models, if configured { vec![model] } else { vec![] });
    }
}

#[test]
fn switching_chat_models_keeps_configured_order_in_both_scopes() {
    let root = tempfile::tempdir().unwrap();
    let mut wb =
        WorkbenchController::new_with_home(root.path().join("home"), None, 640, 360).unwrap();
    let project = root.path().join("notes");
    fs::create_dir_all(&project).unwrap();
    wb.open_or_init_project_directory(&project, Some("Notes"), None, None)
        .unwrap();
    for scope in ["global", "project"] {
        for (choice, expected) in [("", "first"), (" last ", "last"), ("second", "second")] {
            wb.configure_byok_provider(
                scope,
                scope == "project",
                true,
                "ollama",
                choice,
                vec![
                    "first".into(),
                    " second ".into(),
                    "last".into(),
                    "first".into(),
                ],
                "http://127.0.0.1:11434/v1",
                None,
                None,
            )
            .unwrap();
            let config = wb.resolve_byok_snapshot().effective_config;
            assert_eq!(config.model, expected);
            assert_eq!(config.models, ["first", "second", "last"]);
            assert_eq!(
                wb.try_effective_router_config().unwrap().models,
                config.models
            );
        }
    }
}

#[test]
fn stored_key_only_survives_an_unchanged_endpoint() {
    let existing = router("openai", "https://api.openai.com/v1", "sk-keep");
    assert_eq!(
        retained_api_key(&existing, "openai", "https://api.openai.com/v1", None),
        "sk-keep"
    );
    assert_eq!(
        retained_api_key(&existing, "openai", "https://proxy.example/v1", None),
        ""
    );
    assert_eq!(
        retained_api_key(
            &existing,
            "openai-compatible",
            "https://api.openai.com/v1",
            None
        ),
        ""
    );
    // The settings UI normalizes gateway ids (ollama, magpie, ...) to `openai-compatible`.
    let gateway = router("magpie", "http://127.0.0.1:3425/v1", "sk-gateway");
    assert_eq!(
        retained_api_key(
            &gateway,
            "openai-compatible",
            "http://127.0.0.1:3425/v1",
            None
        ),
        "sk-gateway"
    );
    assert_eq!(
        retained_api_key(
            &existing,
            "openai",
            "https://api.openai.com/v1",
            Some(" sk-new ")
        ),
        "sk-new"
    );
    assert_eq!(
        retained_api_key(&existing, "openai", "https://api.openai.com/v1", Some("")),
        ""
    );
}

#[test]
fn draft_config_only_reuses_the_stored_key_for_its_endpoint() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("vault");
    let mut wb = WorkbenchController::new(vault, 320, 240).expect("controller");
    wb.configure_byok_provider(
        "global",
        false,
        true,
        "openai",
        "gpt-4.1",
        vec!["gpt-4.1".into()],
        "https://api.openai.com/v1",
        Some("sk-stored"),
        None,
    )
    .expect("configure");

    let same = wb
        .draft_router_config("global", "openai", "https://api.openai.com/v1", None, None)
        .expect("draft same");
    assert_eq!(same.api_key, "sk-stored");
    let blank = wb
        .draft_router_config(
            "global",
            "openai",
            "https://api.openai.com/v1",
            Some(" "),
            None,
        )
        .expect("draft blank");
    assert_eq!(blank.api_key, "sk-stored");
    let moved = wb
        .draft_router_config("global", "openai", "https://evil.example/v1", None, None)
        .expect("draft moved");
    assert_eq!(moved.api_key, "");
    let typed = wb
        .draft_router_config(
            "global",
            "openai-compatible",
            "https://api.openai.com/v1",
            Some("sk-typed"),
            None,
        )
        .expect("draft typed");
    assert_eq!(typed.api_key, "sk-typed");
    assert_eq!(typed.provider, "openai-compatible");

    // Explicit env var in draft clears the stored key and rejects raw secret strings.
    let via_env = wb
        .draft_router_config(
            "global",
            "openai",
            "https://api.openai.com/v1",
            None,
            Some("OPENAI_API_KEY"),
        )
        .expect("draft env");
    assert_eq!(via_env.api_key, "");
    assert_eq!(via_env.api_key_env, "OPENAI_API_KEY");
    assert!(wb
        .draft_router_config(
            "global",
            "openai",
            "https://api.openai.com/v1",
            None,
            Some("sk-not-an-env-var"),
        )
        .is_err());
}

#[test]
fn offline_capture_needs_no_secret_store_access_but_enabled_requests_still_report_errors() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let vault = Vault::init_bare(tmp.path().join("project")).unwrap();
    let mut wb = WorkbenchController::new_with_home(home.clone(), Some(vault), 320, 240).unwrap();
    fs::write(home.join("secrets.toml"), "[").unwrap();
    assert!(Vault::try_read_router_config_from_ks_dir(&home).is_err());
    for (project_override, enabled) in [(false, false), (true, false), (true, true)] {
        wb.vault
            .as_mut()
            .unwrap()
            .set_project_router_override(RouterSection {
                override_global: project_override,
                enabled,
                ..Default::default()
            })
            .unwrap();
        if enabled {
            assert!(wb.try_effective_router_config().is_err());
        } else {
            assert!(!wb.try_effective_router_config().unwrap().enabled);
            wb.submit_cmd_k_dump(Some("offline".into()), "Offline fact")
                .unwrap();
        }
    }
}

#[test]
fn unsupported_capture_endpoints_skip_keyring_without_affecting_chat_or_manual_probes() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let vault = Vault::init_bare(tmp.path().join("project")).unwrap();
    fs::write(vault.root().join("note.md"), "local note").unwrap();
    let mut wb = WorkbenchController::new_with_home(home.clone(), Some(vault), 320, 240).unwrap();
    fs::write(home.join("secrets.toml"), "[").unwrap();
    // An enabled global provider is inherited until the project opts out.
    fs::write(
        home.join("config.toml"),
        "[router]\nenabled = true\nprovider = 'openai'\nbase_url = 'https://api.example.test/v1'\n",
    )
    .unwrap();
    assert!(wb.try_effective_router_config().is_err());
    assert!(wb
        .draft_router_config(
            "global",
            "openai",
            "https://api.example.test/v1",
            None,
            None
        )
        .is_err());
    wb.submit_cmd_k_dump(Some("offline".into()), "Offline fact")
        .unwrap();

    for (provider, url) in [
        ("openai-compatible", "http://192.0.2.1:11434/v1"),
        ("ollama", "http://localhost/v1"),
    ] {
        wb.vault
            .as_mut()
            .unwrap()
            .set_project_router_override(RouterSection {
                override_global: true,
                ..router(provider, url, "")
            })
            .unwrap();
        assert!(wb.try_effective_router_config().is_err());
        let snapshot = wb
            .extract_from_source_to_case(
                Some("sources/note.md".into()),
                Some("offline".into()),
                None,
                None,
            )
            .unwrap();
        assert!(snapshot.active_file_content.contains("local note"));
    }
}

#[test]
fn snapshot_never_serializes_the_secret() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let vault = Vault::init(tmp.path()).expect("vault");
    let mut wb = WorkbenchController::new(vault, 320, 240).expect("controller");
    wb.configure_byok_provider(
        "global",
        false,
        true,
        "openai",
        "gpt-test",
        vec![],
        "https://api.openai.com/v1",
        Some("sk-top-secret-1234"),
        None,
    )
    .expect("configure");
    let snap = serde_json::to_string(&wb.snapshot_state().expect("snapshot")).expect("json");
    assert!(!snap.contains("sk-top-secret"));
    assert_eq!(wb.effective_router_config().api_key, "sk-top-secret-1234");

    // Saving again without a key keeps it for the same endpoint.
    wb.configure_byok_provider(
        "global",
        false,
        true,
        "openai",
        "gpt-other",
        vec![],
        "https://api.openai.com/v1",
        None,
        None,
    )
    .expect("reconfigure");
    assert_eq!(wb.effective_router_config().api_key, "sk-top-secret-1234");
    assert!(wb.resolve_byok_snapshot().effective_config.api_key_set);

    // Switching to an environment variable clears the stored secret on disk.
    wb.configure_byok_provider(
        "global",
        false,
        true,
        "openai",
        "gpt-other",
        vec![],
        "https://api.openai.com/v1",
        None,
        Some("PATH"),
    )
    .expect("switch to env var");
    assert_eq!(wb.effective_router_config().api_key, "");
    assert_eq!(wb.effective_router_config().api_key_env, "PATH");
    let byok = wb.resolve_byok_snapshot();
    assert!(!byok.effective_config.api_key_set);
    assert_eq!(byok.effective_config.api_key_env, "PATH");
    assert!(byok.effective_config.api_key_available);
}

#[test]
fn imported_principles_keep_their_set_id_and_original_path_even_when_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("notes");
    let dir = project.join(".keystave/principles");
    fs::create_dir_all(&dir).unwrap();
    fs::write(project.join(".keystave/project.json"), "{}").unwrap();
    fs::write(
        dir.join("reading.md"),
        "---\nprinciples_set: epistemology\n---\n\n## [principle] #p-1 Test claims\n- content: Check the evidence.\n",
    )
    .unwrap();
    fs::write(
        dir.join("open.md"),
        "---\nprinciples_set: open-questions\n---\n\n# Pending questions\n",
    )
    .unwrap();

    let mut wb =
        WorkbenchController::new_with_home(tmp.path().join("home"), None, 640, 360).unwrap();
    let snap = wb
        .open_or_init_project_directory(&project, None, None, None)
        .unwrap();
    let files: Vec<_> = snap
        .vault_files
        .iter()
        .map(|f| (f.rel_path.as_str(), f.id.as_str()))
        .collect();
    assert_eq!(
        files,
        [
            ("principles/open.md", "open-questions"),
            ("principles/reading.md", "epistemology"),
        ]
    );
    assert_eq!(snap.scene.nodes.len(), 1);
    assert_eq!(snap.scene.nodes[0].case_id, "epistemology");
}

#[test]
fn selecting_a_registered_legacy_directory_recovers_only_its_missing_identity() {
    for (no_metadata, blank_id) in [(false, false), (false, true), (true, false)] {
        let ws = tempfile::tempdir().unwrap();
        let home = ws.path().join("host");
        let root = ws.path().join("notes");
        let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
        let id = wb
            .open_or_init_project_directory(
                &root,
                Some("Original"),
                Some("adr_architect"),
                Some("Retain this"),
            )
            .unwrap()
            .active_project_id;
        drop(wb);
        let path = root.join(".keystave/project.json");
        let mut old: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        old.as_object_mut().unwrap().remove("project_id");
        if blank_id {
            old["project_id"] = json!("  ");
        }
        old["name"] = json!("Name on disk");
        old["extension"] = json!(["kept"]);
        old["keystave"]["extra"] = json!(true);
        if no_metadata {
            fs::remove_file(&path).unwrap();
        } else {
            fs::write(&path, old.to_string()).unwrap();
        }
        let graph = root.join(".keystave/graph.sqlite");
        fs::remove_file(&graph).unwrap();
        let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
        assert!(keystave_core::projects::reopen::check_implicit(&home, &root).is_err());
        let listed = wb.snapshot_state().unwrap().projects;
        assert_eq!(listed[0].project_id, id);
        assert!(!listed[0].path_missing);
        assert!(wb.switch_project(&id).is_err());
        let pick = wb.inspect_project_directory(&root).unwrap();
        assert!(pick.has_keystave_dir);
        assert!(pick.already_registered_project_id.is_none());
        assert_eq!(
            fs::read_to_string(&path).ok(),
            (!no_metadata).then(|| old.to_string())
        );
        assert!(
            !graph.exists(),
            "reading a legacy entry must not create its index"
        );
        let opened = wb
            .open_or_init_project_directory(Path::new(&pick.path), None, None, None)
            .unwrap();
        assert_eq!(opened.active_project_id, id);
        assert_eq!(opened.projects.len(), 1);
        let restored: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(restored["project_id"], id);
        let expected_name = if no_metadata {
            "Original"
        } else {
            "Name on disk"
        };
        assert_eq!(restored["name"], expected_name);
        assert_eq!(restored["description"], "Retain this");
        assert_eq!(restored["mode"], "adr_architect");
        if !no_metadata {
            assert_eq!(restored["extension"], old["extension"]);
            assert_eq!(restored["keystave"]["extra"], true);
        }
        assert_eq!(
            wb.inspect_project_directory(&root)
                .unwrap()
                .already_registered_project_id,
            Some(id.clone())
        );
        assert_eq!(wb.switch_project(&id).unwrap().active_project_id, id);
        keystave_core::projects::reopen::check_implicit(&home, &root).unwrap();
    }
}

#[test]
fn fixing_bad_markdown_allows_retry_of_the_same_legacy_pick() {
    for (registered, metadata) in [(true, true), (true, false), (false, false)] {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let root = tmp.path().join("legacy");
        let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
        let original = wb
            .open_or_init_project_directory(&root, None, None, None)
            .unwrap()
            .active_project_id;
        if !registered {
            wb.remove_project_from_registry(&original).unwrap();
        }
        let active = wb
            .open_or_init_project_directory(&tmp.path().join("other"), None, None, None)
            .unwrap()
            .active_project_id;
        let meta = root.join(".keystave/project.json");
        if metadata {
            fs::write(&meta, r#"{"name":"Legacy","extension":42}"#).unwrap();
        } else {
            fs::remove_file(&meta).unwrap();
        }
        let before = fs::read(&meta).ok();
        let registry = home.join("projects.json");
        let rows = fs::read(&registry).unwrap();
        let bad = root.join(".keystave/cases/bad.md");
        fs::write(&bad, [0xff, 0xfe]).unwrap();
        let pick = wb.inspect_project_directory(&root).unwrap();
        assert!(wb
            .open_or_init_project_directory(&root, None, None, None)
            .is_err());
        assert_eq!(fs::read(&meta).ok(), before);
        assert_eq!(fs::read(&registry).unwrap(), rows);
        assert_eq!(wb.snapshot_state().unwrap().active_project_id, active);
        fs::remove_file(&bad).unwrap();
        assert_eq!(
            wb.inspect_project_directory(&root)
                .unwrap()
                .inspection_revision,
            pick.inspection_revision
        );
        let snap = wb
            .open_or_init_project_directory(&root, None, None, None)
            .unwrap();
        let restored: Value = serde_json::from_slice(&fs::read(&meta).unwrap()).unwrap();
        assert_eq!(restored["project_id"], snap.active_project_id);
        if registered {
            assert_eq!(snap.active_project_id, original);
        }
        if metadata {
            assert_eq!(restored["extension"], 42);
        }
    }
}

#[test]
fn removing_active_project_skips_damaged_backups_or_opens_empty_workspace() {
    for another in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
        let mut open = |name: &str| {
            wb.open_or_init_project_directory(&tmp.path().join(name), None, None, None)
                .unwrap()
                .active_project_id
        };
        let invalid = open("invalid");
        let broken = open("broken");
        let expected = another.then(|| open("healthy"));
        let active = open("active");
        fs::write(tmp.path().join("invalid/.keystave/config.toml"), "[broken").unwrap();
        fs::write(tmp.path().join("broken/.keystave/cases/bad.md"), [0xff]).unwrap();
        let snap = wb.remove_project_from_registry(&active).unwrap();
        assert_eq!(snap.has_active_project, another);
        assert_eq!(snap.active_project_id, expected.as_deref().unwrap_or(""));
        assert_eq!(read_mcp_tray_config_in_home(&home).1, expected);
        assert!(!snap.projects.iter().any(|p| p.project_id == active));
        for id in [invalid, broken] {
            assert!(snap.projects.iter().any(|p| p.project_id == id));
        }
        assert!(tmp.path().join("active/.keystave/project.json").is_file());
    }
}

#[test]
fn failed_relocation_does_not_claim_a_broken_copy_or_change_the_active_project() {
    // Direct picker, manual relocation from onboarding, and the manual
    // picker while another project stays active all share the same checks.
    for (reopen, has_other) in [(true, true), (false, false), (false, true)] {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("host");
        let old = tmp.path().join("original");
        let moved = tmp.path().join("moved");
        let broken = tmp.path().join("backup");
        let metadata = ".keystave/project.json";
        Vault::init_bare(&old).unwrap();
        let id = keystave_core::register_project_in_home(&home, &old)
            .unwrap()
            .project_id;
        fs::rename(&old, &moved).unwrap();
        Vault::init_bare(&broken).unwrap();
        fs::copy(moved.join(metadata), broken.join(metadata)).unwrap();
        let initial = has_other.then(|| Vault::init_bare(tmp.path().join("other")).unwrap());
        let mut wb = WorkbenchController::new_with_home(home.clone(), initial, 640, 360).unwrap();
        let active = wb.active_project_id.clone();
        let registry = home.join("projects.json");
        let tray = home.join("tray-config.json");
        let before = fs::read(&registry).unwrap();
        let selection = fs::read(&tray).ok();
        let original = fs::read(moved.join(metadata)).unwrap();
        let config = broken.join(".keystave/config.toml");
        let valid = fs::read(&config).unwrap();
        fs::write(&config, "[incomplete").unwrap();
        for phase in ["open", "sync"] {
            if phase == "sync" {
                fs::write(&config, &valid).unwrap();
                fs::write(broken.join(".keystave/cases/invalid.md"), [0xff]).unwrap();
            }
            assert!(wb.relocate_selected_project(&id, &broken, reopen).is_err());
            assert_eq!(wb.active_project_id, active);
            assert_eq!(fs::read(&registry).unwrap(), before);
            assert_eq!(fs::read(&tray).ok(), selection);
            assert_eq!(fs::read(broken.join(metadata)).unwrap(), original);
        }
        let pick = wb.inspect_project_directory(&moved).unwrap();
        assert_eq!(pick.relocate_project_id.as_ref(), Some(&id));
        let snap = wb.relocate_selected_project(&id, &moved, reopen).unwrap();
        if reopen || !has_other {
            assert_eq!(snap.active_project_id, id);
            assert_eq!(
                Path::new(&snap.active_project_root),
                moved.canonicalize().unwrap()
            );
        } else {
            assert_eq!(snap.active_project_id, active);
            assert_eq!(wb.switch_project(&id).unwrap().active_project_id, id);
        }
        assert_eq!(fs::read(moved.join(metadata)).unwrap(), original);
    }
}

#[test]
fn moved_directory_submit_rechecks_a_restored_original_and_preserves_copy_semantics() {
    let ws = tempfile::tempdir().unwrap();
    let home = ws.path().join("host");
    let root = ws.path().join("original");
    Vault::init_bare(&root).unwrap();
    let original = keystave_core::register_project_in_home(&home, &root).unwrap();
    // The folder name alone cannot authorize a relocation.
    let moved = ws.path().join(&original.project_id);
    fs::rename(&root, &moved).unwrap();
    let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
    let file = ".keystave/project.json";
    let bytes = fs::read(moved.join(file)).unwrap();
    fs::remove_file(moved.join(file)).unwrap();
    let pick = wb.inspect_project_directory(&moved).unwrap();
    assert!(pick.relocate_project_id.is_none());
    fs::write(moved.join(file), &bytes).unwrap();
    let pick = wb.inspect_project_directory(&moved).unwrap();
    let id = pick.relocate_project_id.unwrap();
    assert_eq!(id, original.project_id);
    assert!(pick.already_registered_project_id.is_none());

    // The original became available again while the picker was open.
    Vault::init_bare(&root).unwrap();
    fs::write(root.join(file), &bytes).unwrap();
    let before = fs::read(home.join("projects.json")).unwrap();
    assert!(wb.relocate_selected_project(&id, &moved, true).is_err());
    assert!(wb.relocate_project_directory(&id, &moved).is_err());
    assert_eq!(fs::read(home.join("projects.json")).unwrap(), before);
    assert_eq!(fs::read(moved.join(file)).unwrap(), bytes);

    let copy = wb.inspect_project_directory(&moved).unwrap();
    assert!(copy.relocate_project_id.is_none());
    let opened = wb
        .open_or_init_project_directory(&moved, None, None, None)
        .unwrap();
    assert_eq!(opened.active_project_id, format!("{id}-2"));
    assert_eq!(opened.projects.len(), 2);
    assert_eq!(fs::read(root.join(file)).unwrap(), bytes);
}

#[cfg(unix)]
#[test]
fn an_overdue_scan_cannot_block_the_project_picker_or_read_a_replacement_folder() {
    for replacement in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("notes");
        let moved = tmp.path().join("moved");
        let mut wb = WorkbenchController::new_with_home(
            tmp.path().join("home"),
            Some(Vault::init(&root).unwrap()),
            640,
            360,
        )
        .unwrap();
        let id = wb.active_project_id.clone();
        std::fs::rename(&root, &moved).unwrap();
        if replacement {
            Vault::init_bare(&root).unwrap();
            std::fs::write(root.join("foreign.md"), "replacement content").unwrap();
        }
        wb.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
        let snapshot = wb.snapshot_state().unwrap();
        assert!(snapshot
            .projects
            .iter()
            .any(|p| p.project_id == id && p.path_missing));
        assert!(!snapshot
            .vault_files
            .iter()
            .any(|p| p.rel_path == "sources/foreign.md"));
        assert_eq!(root.exists(), replacement);
        let reopened = wb.relocate_selected_project(&id, &moved, true).unwrap();
        assert_eq!(reopened.active_project_id, id);
        assert!(!reopened.read_only_newer_format);
        assert!(!reopened.projects.iter().any(|p| p.path_missing));
    }
}

#[test]
fn legacy_directory_submit_rechecks_the_registration_before_repair() {
    let ws = tempfile::tempdir().unwrap();
    let home = ws.path().join("host");
    let root = ws.path().join("notes");
    let vault = Vault::init_bare(&root).unwrap();
    let registered = keystave_core::register_project_in_home(&home, vault.root()).unwrap();
    drop(vault);
    let path = root.join(".keystave/project.json");
    let registry = home.join("projects.json");
    let original = fs::read(&registry).unwrap();
    let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
    for invalid in [
        "{",
        "[]",
        r#"{"project_id":"another-project"}"#,
        r#"{"project_id":false}"#,
        r#"{"project_id":null}"#,
        r#"{"mode":false}"#,
        r#"{"keystave":{"format":99}}"#,
    ] {
        fs::write(&path, r#"{"project_id":" "}"#).unwrap();
        let pick = wb.inspect_project_directory(&root).unwrap();
        fs::write(&path, invalid).unwrap();
        assert!(wb.inspect_project_directory(&root).is_err(), "{invalid}");
        assert!(
            wb.open_or_init_project_directory(Path::new(&pick.path), None, None, None)
                .is_err(),
            "{invalid}"
        );
        assert!(wb.switch_project(&registered.project_id).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
        assert_eq!(fs::read(&registry).unwrap(), original);
    }
    fs::remove_file(&path).unwrap();
    let mut rows = keystave_core::read_registered_projects_in_home(&home);
    rows[0].mode = "adr_architect".into();
    let snapshot = root.join(".keystave/modes/adr_architect.yml");
    fs::write(snapshot, "schema: 99\n").unwrap();
    keystave_core::write_registered_projects_in_home(&home, &rows).unwrap();
    assert!(wb.inspect_project_directory(&root).is_err());
    assert!(wb
        .open_or_init_project_directory(&root, None, None, None)
        .is_err());
    assert!(!path.exists());
    rows[0].mode = "decision_os".into();
    let mut alias = rows[0].clone();
    alias.path.push(std::path::MAIN_SEPARATOR);
    alias.project_id.push_str("-duplicate");
    rows.push(alias);
    keystave_core::write_registered_projects_in_home(&home, &rows).unwrap();
    assert!(wb
        .open_or_init_project_directory(&root, None, None, None)
        .is_err());
    assert!(!path.exists());
    fs::write(&registry, original).unwrap();
    fs::rename(root.join(".keystave"), ws.path().join("offline")).unwrap();
    assert!(wb
        .open_or_init_project_directory(&root, None, None, None)
        .is_err());
    assert!(!root.join(".keystave").exists());
}

#[test]
fn empty_workspace_and_three_state_mount_and_explorer_ops() {
    let ws = tempfile::tempdir().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let mut wb = WorkbenchController::new_with_home(ks_home.clone(), None, 640, 360)
        .expect("empty workbench");
    let empty_snap = wb.snapshot_state().expect("empty snapshot");
    assert!(!empty_snap.has_active_project);
    assert_eq!(empty_snap.active_project_id, "");
    assert!(empty_snap.projects.is_empty());

    // State 2: Directory with existing nested notes -> no starter `01-kickoff.md` generated!
    let existing_notes_dir = ws.path().join("research-notes");
    fs::create_dir_all(existing_notes_dir.join("literature/2026")).expect("mkdir");
    fs::create_dir_all(existing_notes_dir.join("empty-drafts")).expect("mkdir empty");
    fs::write(
        existing_notes_dir.join("literature/2026/paper-a.md"),
        "# Paper A\n\nKey findings on distributed WAL.",
    )
    .expect("write note");

    let insp = wb
        .inspect_project_directory(&existing_notes_dir)
        .expect("inspect");
    assert!(!insp.has_keystave_dir);
    assert_eq!(insp.existing_source_count, 1);

    let mounted = wb
        .open_or_init_project_directory(
            &existing_notes_dir,
            Some("Research Notes"),
            Some("knowledge_inquiry"),
            Some("Existing Obsidian notes"),
        )
        .expect("mount existing notes");
    assert!(mounted.has_active_project);
    let research_pid = mounted.active_project_id.clone();
    assert!(
        research_pid.starts_with("research-notes-")
            && research_pid.len() == "research-notes-".len() + 6,
        "expected research-notes-<6hex>, got {research_pid}"
    );
    assert!(
        !existing_notes_dir
            .join(".keystave/cases/01-kickoff.md")
            .exists(),
        "existing notes folder must NOT generate a starter case"
    );
    assert!(mounted.source_dirs.contains(&"empty-drafts".to_string()));
    assert!(mounted.source_dirs.contains(&"literature/2026".to_string()));
    assert_eq!(
        mounted.active_file_path,
        "sources/literature/2026/paper-a.md"
    );

    // Extract a node citing the nested source, then move the folder and verify citation rewrite!
    let extracted = wb
        .extract_from_source_to_case(
            Some("sources/literature/2026/paper-a.md".to_string()),
            Some("wal-review".to_string()),
            Some("Key findings on distributed WAL.".to_string()),
            Some("L1-L3".to_string()),
        )
        .expect("extract");
    assert_eq!(extracted.active_file_path, "cases/wal-review.md");

    wb.create_source_directory("archive")
        .expect("mkdir archive");
    let moved = wb
        .move_source_entry("sources/literature", "sources/archive/literature")
        .expect("move dir");
    assert!(moved
        .vault_files
        .iter()
        .any(|f| f.rel_path == "sources/archive/literature/2026/paper-a.md"));
    let case_md = fs::read_to_string(existing_notes_dir.join(".keystave/cases/wal-review.md"))
        .expect("read case");
    assert!(
        case_md.contains("@source: sources/archive/literature/2026/paper-a.md#L1-L3"),
        "folder move must rewrite @source citations:\n{case_md}"
    );

    // State 3: Empty directory -> generates mode-matched `01-kickoff.md`!
    let blank_dir = ws.path().join("fresh-project");
    fs::create_dir_all(&blank_dir).expect("mkdir blank");
    let fresh_snap = wb
        .open_or_init_project_directory(
            &blank_dir,
            Some("Fresh Project"),
            Some("adr_architect"),
            None,
        )
        .expect("init empty dir");
    let fresh_pid = fresh_snap.active_project_id.clone();
    assert!(
        fresh_pid.starts_with("fresh-project-") && fresh_pid.len() == "fresh-project-".len() + 6,
        "expected fresh-project-<6hex>, got {fresh_pid}"
    );
    assert!(blank_dir.join(".keystave/cases/01-kickoff.md").is_file());

    // Remove from registry keeps disk files intact!
    let after_remove = wb
        .remove_project_from_registry(&fresh_pid)
        .expect("remove from registry");
    assert_eq!(after_remove.active_project_id, research_pid);
    assert!(blank_dir.join(".keystave/cases/01-kickoff.md").is_file());
}

#[test]
fn byok_keys_stay_in_private_home_config_and_never_touch_project_config() {
    let ws = tempfile::tempdir().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let proj_dir = ws.path().join("cloud-synced-notes");
    fs::create_dir_all(&proj_dir).expect("mkdir proj");

    let mut wb = WorkbenchController::new_with_home(ks_home.clone(), None, 640, 360)
        .expect("empty workbench");
    wb.open_or_init_project_directory(&proj_dir, Some("Cloud Notes"), Some("universal_core"), None)
        .expect("init project");

    // Pre-create a world-readable `0644` config.toml in `ks_home` to prove atomic `0600` tightening.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let cfg_path = ks_home.join("config.toml");
        fs::write(&cfg_path, "").expect("seed loose config");
        fs::set_permissions(&cfg_path, fs::Permissions::from_mode(0o644)).expect("set loose perms");
    }

    wb.configure_byok_provider(
        "global",
        false,
        true,
        "openai",
        "gpt-4.1",
        vec!["gpt-4.1".into()],
        "https://api.openai.com/v1",
        Some("sk-global-secret-9999"),
        None,
    )
    .expect("configure global");

    let home_cfg_after_global =
        fs::read_to_string(ks_home.join("config.toml")).expect("read home config");
    assert!(
        !home_cfg_after_global.contains("sk-global-secret-9999"),
        "global BYOK key must never be written in plaintext into ~/.keystave/config.toml"
    );
    let proj_cfg_after_global =
        fs::read_to_string(proj_dir.join(".keystave/config.toml")).expect("read proj config");
    assert!(
        !proj_cfg_after_global.contains("sk-global-secret-9999"),
        "global BYOK key must never be copied into <project_dir>/.keystave/config.toml"
    );
    assert_eq!(
        wb.effective_router_config().api_key,
        "sk-global-secret-9999"
    );

    wb.configure_byok_provider(
        "project",
        true,
        true,
        "openai",
        "gpt-4o-mini",
        vec!["gpt-4o-mini".into()],
        "https://api.openai.com/v1",
        Some("sk-proj-secret-7777"),
        None,
    )
    .expect("configure project override");

    let home_cfg_after_override =
        fs::read_to_string(ks_home.join("config.toml")).expect("read home config");
    assert!(
        !home_cfg_after_override.contains("sk-proj-secret-7777"),
        "per-project BYOK key must never be written in plaintext into ~/.keystave/config.toml"
    );
    let proj_cfg_after_override =
        fs::read_to_string(proj_dir.join(".keystave/config.toml")).expect("read proj config");
    assert!(
        !proj_cfg_after_override.contains("sk-proj-secret-7777"),
        "per-project BYOK key must never be written into <project_dir>/.keystave/config.toml"
    );
    assert!(
        !proj_dir.join(".keystave/secrets.enc").exists()
            && !proj_dir.join(".keystave/secrets.toml").exists(),
        "project .keystave/ must never host a secret store file"
    );
    assert!(proj_cfg_after_override.contains("gpt-4o-mini"));
    assert_eq!(wb.effective_router_config().api_key, "sk-proj-secret-7777");
    assert_eq!(
        wb.draft_router_config("project", "openai", "https://api.openai.com/v1", None, None)
            .expect("draft project")
            .api_key,
        "sk-proj-secret-7777"
    );

    let secret_store_path = Vault::secret_store_path_in_ks_dir(&ks_home);
    assert!(
        secret_store_path.is_file(),
        "dedicated secret store must exist in ks_home: {}",
        secret_store_path.display()
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let home_mode = fs::metadata(&ks_home)
            .expect("home meta")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(home_mode, 0o700, "ks_home must be owner-only 0700");
        for name in ["config.toml", "projects.json"] {
            let fmode = fs::metadata(ks_home.join(name))
                .expect("file meta")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(fmode, 0o600, "{name} must be owner-only 0600");
        }
        let secret_mode = fs::metadata(&secret_store_path)
            .expect("secret store meta")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(secret_mode, 0o600, "secret store must be owner-only 0600");
        let proj_cfg_mode = fs::metadata(proj_dir.join(".keystave/config.toml"))
            .expect("proj cfg meta")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            proj_cfg_mode, 0o600,
            "project config.toml must also be 0600"
        );
    }
}

#[test]
fn workbench_startup_auto_migrates_legacy_plaintext_config_secrets() {
    let ws = tempfile::tempdir().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    fs::create_dir_all(&ks_home).expect("mkdir home");
    fs::write(
        ks_home.join("config.toml"),
        r#"schema = 1

[vault]
default_mode = "decision_os"
default_theme = "studio"
default_camera = "2.5d"

[router]
enabled = true
provider = "openai"
model = "gpt-4.1"
models = ["gpt-4.1"]
base_url = "https://api.openai.com/v1"
api_key = "sk-legacy-startup-4242"

[project_api_keys]
demo-proj = "sk-legacy-proj-8484"

[mcp]
http_token = "ks_legacy_startup_token"
permission = "confirm_writes"
"#,
    )
    .expect("seed legacy config");

    let wb = WorkbenchController::new_with_home(ks_home.clone(), None, 320, 240)
        .expect("controller startup");

    // Plaintext secrets are scrubbed from config.toml on startup.
    let cleaned = fs::read_to_string(ks_home.join("config.toml")).expect("read cleaned config");
    assert!(!cleaned.contains("sk-legacy-startup-4242"), "{cleaned}");
    assert!(!cleaned.contains("sk-legacy-proj-8484"), "{cleaned}");
    assert!(!cleaned.contains("ks_legacy_startup_token"), "{cleaned}");
    assert!(cleaned.contains("permission = \"confirm_writes\""));

    // All three migrated secrets remain readable via the controller & vault APIs.
    assert_eq!(
        wb.effective_router_config().api_key,
        "sk-legacy-startup-4242"
    );
    assert_eq!(
        Vault::read_project_api_key_from_ks_dir(&ks_home, "demo-proj").as_deref(),
        Some("sk-legacy-proj-8484")
    );
    assert_eq!(
        Vault::read_mcp_http_token_from_ks_dir(&ks_home).as_deref(),
        Some("ks_legacy_startup_token")
    );
    let snap = wb.resolve_byok_snapshot();
    assert!(snap.effective_config.api_key_set);
    assert_eq!(snap.effective_config.api_key_hint, "");
    assert!(!serde_json::to_string(&snap).expect("json").contains("4242"));
    assert!(!snap.secret_storage.store_file.is_empty());
}

#[test]
fn project_override_scrubs_any_legacy_project_api_key_without_creating_project_secret_store() {
    let ws = tempfile::tempdir().expect("tempdir");
    let ks_home = ws.path().join("ks-home");
    let proj_dir = ws.path().join("legacy-proj");
    fs::create_dir_all(proj_dir.join(".keystave")).expect("mkdir proj");

    let mut wb = WorkbenchController::new_with_home(ks_home.clone(), None, 320, 240)
        .expect("empty workbench");
    wb.open_or_init_project_directory(&proj_dir, Some("Legacy Proj"), Some("universal_core"), None)
        .expect("init proj");

    // Seed a legacy plaintext `api_key` directly inside `<project_dir>/.keystave/config.toml`.
    let proj_cfg_path = proj_dir.join(".keystave/config.toml");
    let seeded = fs::read_to_string(&proj_cfg_path).expect("read proj cfg")
        + "api_key = \"sk-legacy-project-leak\"\n";
    fs::write(&proj_cfg_path, seeded).expect("seed legacy project api_key");

    // Reopen so the vault loads the legacy project config, then save a project override.
    let mut wb2 = WorkbenchController::new_with_home(
        ks_home.clone(),
        Some(Vault::open(&proj_dir).expect("reopen")),
        320,
        240,
    )
    .expect("reopen controller");
    wb2.configure_byok_provider(
        "project",
        true,
        true,
        "openai",
        "gpt-4.1",
        vec!["gpt-4.1".into()],
        "https://api.openai.com/v1",
        Some("sk-clean-project-key"),
        None,
    )
    .expect("configure project override");

    // Project directory must contain ZERO secrets and ZERO secret store files.
    let proj_cfg_after = fs::read_to_string(&proj_cfg_path).expect("read cleaned proj cfg");
    assert!(!proj_cfg_after.contains("sk-legacy-project-leak"));
    assert!(!proj_cfg_after.contains("sk-clean-project-key"));
    assert!(!proj_dir.join(".keystave/secrets.enc").exists());
    assert!(!proj_dir.join(".keystave/secrets.toml").exists());
    assert_eq!(
        wb2.effective_router_config().api_key,
        "sk-clean-project-key"
    );
}

#[test]
fn overdue_safety_scan_waits_for_valid_config_and_then_resumes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("vault");
    let vault = Vault::init(&root).unwrap();
    let mut wb =
        WorkbenchController::new_with_home(tmp.path().join("home"), Some(vault), 640, 360).unwrap();
    let prior = wb.snapshot_revisions().unwrap();
    let path = root.join(".keystave/config.toml");
    let original = std::fs::read(&path).unwrap();
    std::fs::write(&path, "[vault").unwrap();
    std::fs::write(root.join("external.md"), "after the last scan").unwrap();
    wb.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
    let paused = wb.snapshot_revisions().unwrap();
    assert_eq!(paused.config, prior.config + 1);
    assert_eq!(paused.files, prior.files);
    assert!(!wb
        .sync_external_changes(&[root.join("external.md")])
        .unwrap());
    assert_eq!(wb.snapshot_revisions().unwrap(), paused);
    assert!(wb.snapshot_state().unwrap().project_config_unreadable);

    wb.last_safety_sync = Instant::now();
    std::fs::write(
        root.join(".keystave/cases/external.md"),
        "---\ncase_id: external\ntitle: External\n---\n- [fact] #from-disk external edit\n",
    )
    .unwrap();
    std::fs::write(&path, original).unwrap();
    let resumed = wb.snapshot_revisions().unwrap();
    assert!(resumed.config > paused.config && resumed.files > paused.files);
    assert!(resumed.scene > paused.scene);
    assert_eq!(wb.snapshot_revisions().unwrap(), resumed);
    let snap = wb.snapshot_state().unwrap();
    assert!(!snap.project_config_unreadable && !snap.read_only_newer_format);
    assert!(snap
        .vault_files
        .iter()
        .any(|entry| entry.rel_path == "sources/external.md"));
}

#[test]
fn safety_scan_after_upgrade_uses_markdown_without_reading_a_future_revision_table() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("vault");
    let external = Vault::init(&root).unwrap();
    let mut wb = WorkbenchController::new_with_home(
        tmp.path().join("home"),
        Some(Vault::open(&root).unwrap()),
        640,
        360,
    )
    .unwrap();
    let prior = wb.snapshot_revisions().unwrap();
    let active = wb.active_file_path.clone();
    external
        .db()
        .connection()
        .execute_batch(
            "PRAGMA user_version = 99; ALTER TABLE project_revision RENAME TO future_revision;",
        )
        .unwrap();
    wb.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
    let next = wb.snapshot_revisions().unwrap();
    assert!(next.config > prior.config);
    assert_eq!(wb.active_file_path, active);
    assert!(wb.snapshot_state().unwrap().read_only_newer_format);
    assert!(!wb.current_scene.nodes.is_empty());
    wb.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
    assert_eq!(wb.snapshot_revisions().unwrap(), next);
    assert!(external.db().project_revision().is_err());
    assert!(external
        .db()
        .connection()
        .prepare("SELECT * FROM future_revision")
        .is_ok());
}

#[test]
fn safety_scan_picks_up_a_branch_only_deletion_and_falls_back_to_main() {
    let tmp = tempfile::tempdir().unwrap();
    let vault = Vault::init(tmp.path().join("vault")).unwrap();
    let file = vault.root().join(".keystave/what-if/alt.md");
    let mut wb =
        WorkbenchController::new_with_home(tmp.path().join("home"), Some(vault), 640, 360).unwrap();
    wb.create_what_if_branch(
        "alt",
        Some("getting-started".into()),
        None,
        "Alternative",
        "H1",
        Some("D1"),
        None,
    )
    .unwrap();
    let before = wb.snapshot_revisions().unwrap();
    assert_eq!(wb.active_branch_id, "what-if/alt");
    assert!(wb
        .current_scene
        .nodes
        .iter()
        .any(|n| n.branch_id == "what-if/alt"));
    std::fs::remove_file(file).unwrap();
    wb.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
    let after = wb.snapshot_revisions().unwrap();
    assert!(after.scene > before.scene && after.files > before.files);
    assert_eq!(wb.active_branch_id, "main");
    assert!(!wb
        .current_scene
        .nodes
        .iter()
        .any(|n| n.branch_id == "what-if/alt"));
    wb.last_safety_sync = Instant::now() - SAFETY_SYNC_INTERVAL;
    assert_eq!(wb.snapshot_revisions().unwrap(), after);
}

#[test]
fn explicit_tray_saves_acknowledge_both_domains_once_and_keep_polling_quiet() {
    let tmp = tempfile::tempdir().unwrap();
    let mut wb =
        WorkbenchController::new_with_home(tmp.path().join("home"), None, 640, 360).unwrap();
    let mut expected = wb.snapshot_revisions().unwrap();
    for show in [false, true, true] {
        wb.configure_system_tray_display(None, Some(show), None)
            .unwrap();
        expected.config += 1;
        expected.tray += 1;
        assert_eq!(wb.revisions(), expected);
        assert_eq!(wb.snapshot_revisions().unwrap(), expected);
    }
    wb.set_mcp_project_scope("all").unwrap();
    expected.config += 1;
    expected.tray += 1;
    assert_eq!(wb.snapshot_revisions().unwrap(), expected);
}

#[test]
fn failed_pin_keeps_the_old_project_scope_and_display_settings() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
    let target = wb
        .open_or_init_project_directory(&tmp.path().join("other"), None, None, None)
        .unwrap()
        .active_project_id;
    let active = wb
        .open_or_init_project_directory(&tmp.path().join("active"), None, None, None)
        .unwrap()
        .active_project_id;
    wb.set_mcp_project_scope(&active).unwrap();
    let tray = home.join("tray-config.json");
    let initial = fs::read(&tray).unwrap();
    let bad = tmp.path().join("other/.keystave/cases/bad.md");
    fs::write(&bad, [0xff]).unwrap();
    assert!(wb.set_mcp_project_scope(&target).is_err());
    assert!(wb
        .configure_system_tray_display(Some("project"), Some(true), Some(&target))
        .is_err());
    assert_eq!(wb.active_project_id, active);
    assert_eq!(wb.mcp_project_scope, active);
    assert_eq!(wb.tray_icon_status_mode, "none");
    assert!(!wb.tray_menu_show_status);
    assert_eq!(fs::read(&tray).unwrap(), initial);
    fs::remove_file(&bad).unwrap();
    let snap = wb
        .configure_system_tray_display(Some("project"), Some(true), Some(&target))
        .unwrap();
    assert_eq!(snap.active_project_id, target);
    assert_eq!(
        read_mcp_tray_config_in_home(&home),
        (target.clone(), Some(target), "project".into(), true)
    );
}

#[test]
fn external_selection_waits_for_readable_files_without_interrupting_the_current_view() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
    let target = wb
        .open_or_init_project_directory(&tmp.path().join("other"), None, None, None)
        .unwrap()
        .active_project_id;
    let active = wb
        .open_or_init_project_directory(&tmp.path().join("active"), None, None, None)
        .unwrap()
        .active_project_id;
    let bad = tmp.path().join("other/.keystave/cases/bad.md");
    fs::write(&bad, [0xff]).unwrap();
    let rev = wb.snapshot_revisions().unwrap();
    keystave_core::write_mcp_tray_config_in_home(&home, &target, Some(&target), "project", true)
        .unwrap();
    let pending = wb.snapshot_revisions().unwrap();
    assert!(pending.tray > rev.tray);
    assert_eq!(pending.scene, rev.scene);
    assert_eq!(wb.snapshot_state().unwrap().active_project_id, active);
    fs::remove_file(&bad).unwrap();
    assert_eq!(wb.snapshot_state().unwrap().active_project_id, target);
    wb.switch_project(&active).unwrap();
    assert_eq!(
        read_mcp_tray_config_in_home(&home),
        (target, Some(active), "project".into(), true)
    );
}

#[test]
fn removing_the_old_active_project_preserves_a_newer_external_selection() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
    let mut open = |name: &str| {
        wb.open_or_init_project_directory(&tmp.path().join(name), None, None, None)
            .unwrap()
            .active_project_id
    };
    let first = open("first");
    let newer = open("newer");
    let old = open("old");
    keystave_core::write_mcp_tray_config_in_home(&home, &newer, Some(&newer), "project", true)
        .unwrap();
    let file = home.join("tray-config.json");
    let before = fs::read(&file).unwrap();
    let snap = wb.remove_project_from_registry(&old).unwrap();
    assert_eq!(snap.active_project_id, newer);
    assert_eq!(wb.mcp_project_scope, newer);
    assert!(snap.projects.iter().any(|p| p.project_id == first));
    assert!(!snap.projects.iter().any(|p| p.project_id == old));
    assert_eq!(fs::read(&file).unwrap(), before);
}

#[test]
fn a_partial_tray_file_cannot_switch_back_to_the_old_project_during_polling() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let mut wb = WorkbenchController::new_with_home(home.clone(), None, 640, 360).unwrap();
    let first = wb
        .open_or_init_project_directory(&tmp.path().join("first"), None, None, None)
        .unwrap()
        .active_project_id;
    let second = wb
        .open_or_init_project_directory(&tmp.path().join("second"), None, None, None)
        .unwrap()
        .active_project_id;
    wb.set_mcp_project_scope(&second).unwrap();
    let tray = home.join("tray-config.json");
    let bytes = fs::read(&tray).unwrap();
    let invalid =
        json!({"active_project_id":second,"tray_menu_show_status":{"version":2}}).to_string();
    fs::write(&tray, &invalid).unwrap();
    assert_eq!(wb.switch_project(&first).unwrap().active_project_id, first);
    assert_eq!(wb.snapshot_state().unwrap().active_project_id, first);
    assert!(wb
        .configure_system_tray_display(None, Some(true), None)
        .is_err());
    assert_eq!(wb.mcp_project_scope, second);
    assert_eq!(fs::read_to_string(&tray).unwrap(), invalid);
    fs::write(&tray, bytes).unwrap();
    assert_eq!(wb.snapshot_state().unwrap().active_project_id, second);
}
