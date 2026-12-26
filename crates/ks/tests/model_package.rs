//! Standalone CLI users and desktop share the same application-level E5 cache.
use std::{fs, path::Path, process::Command};

use keystave_core::{embedding, fixtures::e5_package, Vault, SEMANTIC_RECALL_PLUGIN_ID};
use serde_json::{json, Value};

fn model(home: &Path, action: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_keystave"));
    cmd.env("KEYSTAVE_HOME", home).args(["model", action]);
    cmd
}

fn result(cmd: &mut Command) -> Value {
    let out = cmd.output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn install_and_revoke_without_a_project_or_plugin_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let run = |action| result(&mut model(&home, action));
    let status = |state: &str, allowed: bool| json!({"model": embedding::MODEL, "state": state, "download_allowed": allowed});
    assert_eq!(run("status"), status("missing", false));
    assert!(!home.exists());

    let zip = e5_package(tmp.path());
    assert_eq!(
        result(model(&home, "import").arg(&zip)),
        status("ready", false)
    );
    assert_eq!(run("status"), status("ready", false));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(home.metadata().unwrap().permissions().mode() & 0o777, 0o700);
    }
    assert!(!home.join("plugins.json").exists());
    let plugins = home.join("plugins.json");
    let original =
        json!({"version":1, "enabled_map":{SEMANTIC_RECALL_PLUGIN_ID:false}}).to_string();
    fs::write(&plugins, &original).unwrap();

    // The verified cache satisfies an explicit download without making a request.
    assert_eq!(run("download"), status("ready", true));
    assert!(embedding::local_model_download_allowed(&home));
    assert_eq!(run("status"), status("ready", true));
    assert_eq!(run("revoke"), status("ready", false));
    assert!(!embedding::local_model_download_allowed(&home));
    assert_eq!(run("status"), status("ready", false));
    assert_eq!(fs::read_to_string(plugins).unwrap(), original);
    assert!(!home.join("projects.json").exists());
}

#[test]
fn project_directory_cannot_be_used_as_model_home() {
    let tmp = tempfile::tempdir().unwrap();
    drop(Vault::init_bare(tmp.path()).unwrap());
    let out = model(tmp.path(), "status").output().unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("outside project directories"));
    assert!(!tmp.path().join("models").exists());
}
