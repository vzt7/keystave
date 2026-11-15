//! `delete_canvas_theme` / `rename_canvas_theme`: managing the primary root's vault theme files from the
//! settings panel (`docs/modules/canvas-themes.md` §6.5).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::save::{is_builtin_id, layer_path_in_ks_dir, write_theme_file_in_ks_dir, ThemeFileBody};
use super::{
    builtin_layers, is_slug, ks_dir_layers, parse_layer, resolve_layer, CanvasThemeName,
    CanvasThemeSource, ThemeLayer, MAX_ID_CHARS,
};

/// Refuses when another vault theme `extends` the vault-only theme `id`: it would stop loading.
fn refuse_dependents(vault: &BTreeMap<String, ThemeLayer>, id: &str) -> Result<(), String> {
    if is_builtin_id(id) {
        // Dependents fall back to the built-in of that id.
        return Ok(());
    }
    let dependents: Vec<String> = vault
        .values()
        .filter(|layer| layer.id != id && layer.extends.as_deref() == Some(id))
        .map(|layer| format!("`{}`", layer.id))
        .collect();
    if dependents.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{} extend `{id}`; change their `extends` or delete them first",
            dependents.join(", ")
        ))
    }
}

/// Deletes the vault theme file of `id` and returns its path. Deleting a file that overrides a
/// built-in brings the built-in back; a theme other vault themes extend is refused.
pub fn delete_vault_theme(vault_root: &Path, id: &str) -> Result<PathBuf, String> {
    delete_theme_in_ks_dir(&vault_root.join(".keystave"), id)
}

/// Deletes `<ks_dir>/themes/<id>.yml` and returns its path.
pub fn delete_theme_in_ks_dir(ks_dir: &Path, id: &str) -> Result<PathBuf, String> {
    let vault = ks_dir_layers(ks_dir, &mut Vec::new());
    let layer = vault
        .get(id)
        .ok_or_else(|| format!("`{id}` is not a theme file in .keystave/themes/"))?;
    refuse_dependents(&vault, id)?;
    let path = layer_path_in_ks_dir(ks_dir, &layer.file);
    fs::remove_file(&path).map_err(|err| format!("cannot delete {}: {err}", path.display()))?;
    Ok(path)
}

/// Gives the vault theme `from` the id `to` (its file becomes `<to>.yml`) and, with `name`, a new
/// display name; returns the new file's path.
pub fn rename_vault_theme(
    vault_root: &Path,
    from: &str,
    to: &str,
    name: Option<CanvasThemeName>,
) -> Result<PathBuf, String> {
    rename_theme_in_ks_dir(&vault_root.join(".keystave"), from, to, name)
}

/// Gives `<ks_dir>/themes/<from>.yml` the id `to` (`<to>.yml`) and, with `name`, a new display name.
pub fn rename_theme_in_ks_dir(
    ks_dir: &Path,
    from: &str,
    to: &str,
    name: Option<CanvasThemeName>,
) -> Result<PathBuf, String> {
    let mut vault = ks_dir_layers(ks_dir, &mut Vec::new());
    let existing = vault
        .get(from)
        .cloned()
        .ok_or_else(|| format!("`{from}` is not a theme file in .keystave/themes/"))?;
    if is_builtin_id(from) {
        return Err(format!(
            "`{from}` overrides a built-in theme; save it under a new id instead of renaming it"
        ));
    }
    let to = to.trim();
    if !is_slug(to) || to.len() > MAX_ID_CHARS {
        return Err(format!(
            "id `{to}` must be lower-case letters, digits, `-` or `_`, at most {MAX_ID_CHARS} characters"
        ));
    }
    if is_builtin_id(to) {
        return Err(format!("`{to}` is a built-in theme id"));
    }
    if to != from {
        if vault.contains_key(to) {
            return Err(format!("a theme with the id `{to}` already exists"));
        }
        refuse_dependents(&vault, from)?;
    }

    let body = ThemeFileBody {
        id: to.to_string(),
        name: name.or_else(|| existing.name.clone()),
        ..ThemeFileBody::from_layer(&existing)
    }
    .to_yaml("# Canvas theme renamed in the Keystave settings panel (schema 1, docs/modules/canvas-themes.md).\n")?;
    let file = format!(".keystave/themes/{to}.yml");
    let mut diagnostics = Vec::new();
    let layer = parse_layer(&body, to, &file, CanvasThemeSource::Vault, &mut diagnostics)?
        .ok_or_else(|| "the renamed theme is not a schema 1 file".to_string())?;
    vault.remove(from);
    vault.insert(layer.id.clone(), layer.clone());
    resolve_layer(&layer, &builtin_layers(&mut Vec::new()), &vault)?;

    let path = write_theme_file_in_ks_dir(ks_dir, to, &body)?;
    let previous = layer_path_in_ks_dir(ks_dir, &existing.file);
    if previous != path {
        fs::remove_file(&previous)
            .map_err(|err| format!("cannot remove {}: {err}", previous.display()))?;
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::super::save::save_vault_theme;
    use super::super::{themes_dir, CanvasThemeCatalog, CanvasThemeDraft};
    use super::*;
    use tempfile::TempDir;

    fn save(root: &Path, id: &str, extends: &str) {
        save_vault_theme(
            root,
            &CanvasThemeDraft {
                id: id.to_string(),
                name: CanvasThemeName {
                    zh: id.to_string(),
                    en: id.to_string(),
                },
                extends: extends.to_string(),
                tokens: BTreeMap::from([("accent.primary".to_string(), "#7AA2F7".to_string())]),
                modules: BTreeMap::new(),
                module_params: BTreeMap::new(),
            },
        )
        .expect("save");
    }

    fn files(root: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(themes_dir(root))
            .expect("themes dir")
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn deleting_refuses_a_theme_others_extend() {
        let tmp = TempDir::new().expect("tempdir");
        save(tmp.path(), "night", "cosmos");
        save(tmp.path(), "night-blue", "night");
        let refused = delete_vault_theme(tmp.path(), "night").expect_err("has a dependent");
        assert!(refused.contains("`night-blue`"), "{refused}");
        delete_vault_theme(tmp.path(), "night-blue").expect("delete the child");
        delete_vault_theme(tmp.path(), "night").expect("delete the parent");
        assert!(files(tmp.path()).is_empty());
        assert!(delete_vault_theme(tmp.path(), "night").is_err(), "gone");
    }

    #[test]
    fn deleting_an_override_brings_the_builtin_back() {
        let tmp = TempDir::new().expect("tempdir");
        let dir = themes_dir(tmp.path());
        fs::create_dir_all(&dir).expect("dir");
        fs::write(
            dir.join("sky.yml"),
            "schema: 1\nid: sky\nextends: sky\ntokens:\n  canvas.ground: \"#000000\"\n",
        )
        .expect("write");
        save(tmp.path(), "my-sky", "sky");
        delete_vault_theme(tmp.path(), "sky").expect("delete the override");
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        assert_eq!(
            catalog.get("sky").expect("sky").token("canvas.ground"),
            "#071213"
        );
    }

    #[test]
    fn renaming_moves_the_file_and_upgrades_a_legacy_one() {
        let tmp = TempDir::new().expect("tempdir");
        let dir = themes_dir(tmp.path());
        fs::create_dir_all(&dir).expect("dir");
        fs::write(
            dir.join("blueprint_cad.yml"),
            "id: \"blueprint_cad\"\nname: \"Architectural Blueprint\"\nbackground_color: \"#0F2537\"\npositive_edge_color: \"#38BDF8\"\n",
        )
        .expect("write");
        let renamed = rename_vault_theme(
            tmp.path(),
            "blueprint_cad",
            "blueprint",
            Some(CanvasThemeName {
                zh: "工程蓝图".to_string(),
                en: "Blueprint".to_string(),
            }),
        )
        .expect("rename");
        assert!(renamed.ends_with("blueprint.yml"));
        assert_eq!(files(tmp.path()), ["blueprint.yml"]);
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(
            catalog.diagnostics.is_empty(),
            "no legacy warning: {:?}",
            catalog.diagnostics
        );
        let blueprint = catalog.get("blueprint").expect("renamed");
        assert_eq!(blueprint.name.zh, "工程蓝图");
        assert_eq!(blueprint.token("accent.primary"), "#38BDF8");
        assert_eq!(blueprint.modules.backdrop3d, "topo", "still extends sky");
    }

    #[test]
    fn renaming_refuses_builtins_taken_ids_and_dependents() {
        let tmp = TempDir::new().expect("tempdir");
        save(tmp.path(), "night", "cosmos");
        save(tmp.path(), "dusk", "cosmos");
        save(tmp.path(), "night-blue", "night");
        for (from, to, expected) in [
            ("night", "dusk", "already exists"),
            ("night", "cosmos", "built-in"),
            ("night", "glass", "built-in"),
            ("night", "Night", "lower-case"),
            ("night", "night-2", "`night-blue`"),
            ("nope", "x", "not a theme file"),
        ] {
            let err = rename_vault_theme(tmp.path(), from, to, None).expect_err(to);
            assert!(err.contains(expected), "{from} -> {to}: {err}");
        }
        rename_vault_theme(
            tmp.path(),
            "night",
            "night",
            Some(CanvasThemeName {
                zh: "夜".to_string(),
                en: "Night".to_string(),
            }),
        )
        .expect("a name-only rename keeps dependents working");
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        assert_eq!(catalog.get("night").expect("night").name.en, "Night");
    }
}
