//! `keystave lint`: non-blocking schema & structural lint checks for the active mode.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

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

fn stdout(out: &Output) -> String {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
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
