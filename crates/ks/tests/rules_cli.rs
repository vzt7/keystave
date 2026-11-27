//! `keystave rules`: the block that tells external agents when to recall, record and falsify,
//! printed for a project or kept up to date inside AGENTS.md / CLAUDE.md / Cursor rules.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use keystave_core::agent_rules::{RULES_BEGIN_MARKER, RULES_END_MARKER};
use tempfile::TempDir;

fn keystave(args: &[&str], ks_home: &Path, vault: &Path) -> Output {
    Command::new(env!("CARGO_BIN_EXE_keystave"))
        .env("KEYSTAVE_HOME", ks_home)
        .args(args)
        .arg("--vault")
        .arg(vault)
        .output()
        .expect("run keystave")
}

fn init_workspace(tmp: &TempDir) -> (PathBuf, PathBuf) {
    let ks_home = tmp.path().join("ks-home");
    let vault = tmp.path().join("vault");
    let out = Command::new(env!("CARGO_BIN_EXE_keystave"))
        .env("KEYSTAVE_HOME", &ks_home)
        .arg("init")
        .arg(&vault)
        .output()
        .expect("run keystave init");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    (ks_home, vault)
}

fn add_project(tmp: &TempDir, ks_home: &Path, dir_name: &str) -> String {
    let root = tmp.path().join(dir_name);
    let out = Command::new(env!("CARGO_BIN_EXE_keystave"))
        .env("KEYSTAVE_HOME", ks_home)
        .arg("init")
        .arg(&root)
        .output()
        .expect("init project");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    keystave_core::resolve_vault_project_id_from_root(&root)
}

fn stdout(out: &Output) -> String {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[test]
fn rules_print_a_marked_block_for_the_active_project() {
    let tmp = TempDir::new().unwrap();
    let (ks_home, vault) = init_workspace(&tmp);
    let vault_pid = keystave_core::resolve_vault_project_id_from_root(&vault);
    let printed = stdout(&keystave(&["rules"], &ks_home, &vault));
    assert!(printed.starts_with(RULES_BEGIN_MARKER), "{printed}");
    assert!(printed.trim_end().ends_with(RULES_END_MARKER));
    assert!(printed.contains(&format!("`{vault_pid}`")), "{printed}");
    assert!(printed.contains("switch_project: false"));
}

#[test]
fn rules_target_a_named_project_and_refuse_unknown_ones() {
    let tmp = TempDir::new().unwrap();
    let (ks_home, vault) = init_workspace(&tmp);
    let api_pid = add_project(&tmp, &ks_home, "proj-api");
    assert!(api_pid.starts_with("proj-api-"), "got {api_pid}");

    let printed = stdout(&keystave(
        &["rules", "--project", &api_pid],
        &ks_home,
        &vault,
    ));
    assert!(printed.contains(&format!("`{api_pid}`")));

    let refused = keystave(&["rules", "--project", "proj-missing"], &ks_home, &vault);
    assert!(!refused.status.success());
    let err = String::from_utf8_lossy(&refused.stderr);
    assert!(err.contains("Unknown project `proj-missing`"), "{err}");
    assert!(err.contains(&api_pid), "{err}");
}

#[test]
fn rules_write_inserts_the_block_once_and_refreshes_it_in_place() {
    let tmp = TempDir::new().unwrap();
    let (ks_home, vault) = init_workspace(&tmp);
    let agents_md = tmp.path().join("AGENTS.md");
    fs::write(&agents_md, "# Repo rules\n\nKeep tests green.\n").unwrap();
    let target = agents_md.to_str().unwrap();

    stdout(&keystave(&["rules", "--write", target], &ks_home, &vault));
    let first = fs::read_to_string(&agents_md).unwrap();
    assert!(first.starts_with("# Repo rules\n\nKeep tests green.\n\n"));
    assert_eq!(first.matches(RULES_BEGIN_MARKER).count(), 1);

    stdout(&keystave(&["rules", "--write", target], &ks_home, &vault));
    assert_eq!(fs::read_to_string(&agents_md).unwrap(), first);
}

#[test]
fn rules_cursor_format_writes_an_always_applied_mdc_file() {
    let tmp = TempDir::new().unwrap();
    let (ks_home, vault) = init_workspace(&tmp);
    let mdc = tmp.path().join(".cursor/rules/keystave.mdc");
    stdout(&keystave(
        &[
            "rules",
            "--format",
            "cursor",
            "--write",
            mdc.to_str().unwrap(),
        ],
        &ks_home,
        &vault,
    ));
    let written = fs::read_to_string(&mdc).unwrap();
    assert!(written.starts_with("---\n"), "{written}");
    assert!(written.contains("alwaysApply: true"));
    assert!(written.contains(RULES_BEGIN_MARKER));
}

#[test]
fn lint_cli_outputs_json_findings_nonblocking() {
    let tmp = TempDir::new().unwrap();
    let (ks_home, vault) = init_workspace(&tmp);
    let case_md = r#"---
case_id: lint-cli
title: Lint CLI
track: eng
---

## 2026-06-05
- [decision] #d-noback Orphan active decision
"#;
    fs::write(vault.join(".keystave/cases/lint-cli.md"), case_md).unwrap();
    let out = keystave(&["lint", "--json"], &ks_home, &vault);
    let txt = stdout(&out);
    let parsed: serde_json::Value = serde_json::from_str(&txt).expect("valid lint json");
    let findings = parsed["findings"].as_array().expect("findings array");
    assert!(
        findings
            .iter()
            .any(|f| f["code"] == "decision_without_grounds" && f["node_id"] == "d-noback"),
        "{txt}"
    );
}
