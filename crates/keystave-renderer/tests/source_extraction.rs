//! Extraction must fail before resolving the model or mutating the destination.
use keystave_core::Vault;
use keystave_renderer::WorkbenchController;
use std::fs;

#[test]
fn unavailable_sources_invalid_ranges_and_stale_excerpts_never_create_a_case() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let vault = Vault::init_bare(root).unwrap();
    let mut wb = WorkbenchController::new(vault, 640, 480).unwrap();
    fs::write(root.join("note.md"), "# Heading\n\nActual text.\n").unwrap();
    fs::write(root.join("blank.md"), " \r\n\t").unwrap();
    fs::write(
        root.join("meta.md"),
        "---\ntitle: Draft\n---\n# Title\n> 类型：自由随写 / 原始事实来源\n- \n",
    )
    .unwrap();
    fs::write(root.join("binary.txt"), [0xff, 0xfe]).unwrap();
    fs::create_dir(root.join("folder.md")).unwrap();
    let before = wb.snapshot_state().unwrap();
    let mut reject = |name: &str, excerpt: Option<&str>, range: Option<&str>| {
        let result = wb.extract_from_source_to_case(
            Some(format!("sources/{name}")),
            Some("unsafe".into()),
            excerpt.map(str::to_owned),
            range.map(str::to_owned),
        );
        assert!(result.is_err(), "accepted {name} {excerpt:?} {range:?}");
        assert!(!root.join(".keystave/cases/unsafe.md").exists());
        assert_eq!(wb.revisions(), before.revisions);
    };
    for name in [
        "missing.md",
        "blank.md",
        "meta.md",
        "binary.txt",
        "folder.md",
    ] {
        reject(name, None, None);
        reject(name, Some("invented"), None);
    }
    for range in [
        "L0",
        "L3-L2",
        "#L3-L4",
        "L1-L2",
        "3",
        "L3-extra",
        "L3-L3 forged",
        "L18446744073709551616",
    ] {
        reject("note.md", None, Some(range));
    }
    reject("note.md", Some("stale text"), None);
    reject("note.md", Some("Actual text"), Some("L1"));
    fs::remove_file(root.join("note.md")).unwrap();
    reject("note.md", Some("Actual text"), Some("L3"));
    assert!(wb
        .snapshot_state()
        .unwrap()
        .overview
        .recent_mutations
        .is_empty());
}

#[test]
fn citations_cover_the_actual_body_or_selected_lines_instead_of_a_fixed_range() {
    let temp = tempfile::tempdir().unwrap();
    let vault = Vault::init_bare(temp.path()).unwrap();
    fs::write(temp.path().join("note.md"), "---\r\ntitle: Paper\r\n---\r\n# Heading\r\n\r\n- first fact\r\nsecond fact\r\nthird fact\r\n").unwrap();
    let mut wb = WorkbenchController::new(vault, 640, 480).unwrap();
    for (id, excerpt, range, expected, anchor) in [
        ("auto", None, None, "first fact", "#L6-L7"),
        ("selection", Some("second fact"), None, "second fact", "#L7"),
        ("single", None, Some("#L8"), "third fact", "#L8"),
        (
            "range",
            Some("second fact\nthird fact"),
            Some("L7-8"),
            "third fact",
            "#L7-L8",
        ),
    ] {
        let snap = wb
            .extract_from_source_to_case(
                Some("sources/note.md".into()),
                Some(id.into()),
                excerpt.map(str::to_owned),
                range.map(str::to_owned),
            )
            .unwrap();
        let md = snap.active_file_content;
        assert!(md.contains(expected), "{md}");
        assert!(
            md.contains(&format!("@source: sources/note.md{anchor} \"Paper\"")),
            "{md}"
        );
        if id != "auto" {
            assert!(!md.contains("first fact"));
        }
    }
}

#[test]
fn template_instructions_do_not_turn_into_facts() {
    let temp = tempfile::tempdir().unwrap();
    let vault = Vault::init_bare(temp.path()).unwrap();
    let mut wb = WorkbenchController::new(vault, 640, 480).unwrap();
    let note = wb.create_source_file("empty", "Draft", None, None).unwrap();
    let mut extract = || {
        wb.extract_from_source_to_case(
            Some("sources/empty.md".into()),
            Some("target".into()),
            None,
            None,
        )
    };
    assert!(extract().is_err());
    assert!(!temp.path().join(".keystave/cases/target.md").exists());
    fs::write(
        temp.path().join("empty.md"),
        format!("{}\n> Original quotation.\n", note.active_file_content),
    )
    .unwrap();
    let snap = extract().unwrap();
    assert!(snap.active_file_content.contains("Original quotation."));
    assert!(!snap.active_file_content.contains("在此自由记录"));
}
