#!/usr/bin/env python3
"""Seed test datasets into standalone colocated Keystave project directories.

Dataset loader for `tests/datasets/`: writes each selected dataset as an independent project
directory `<vault>/<project_id>/` (or directly into `<vault>/` with `--as-primary <id>`, placing
any additional datasets as siblings `<vault.parent>/<project_id>/`). Each project keeps its raw
source notes at `<project_dir>/*.md` and its structured graph tiers under `<project_dir>/.keystave/`.
`Vault::open` builds `graph.sqlite` on first open because the script never writes a database.

Usage:
    python3 scripts/seed-mock-data.py --list
    python3 scripts/seed-mock-data.py --verify-manifest
    python3 scripts/seed-mock-data.py --vault ./demo-projects
    python3 scripts/seed-mock-data.py --vault ./demo-projects --only ds-adr-incident,proj-stress-mesh
    python3 scripts/seed-mock-data.py --vault ./demo-projects --force   # replace existing projects
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATASET_ROOT = ROOT / "tests" / "datasets"
TIERS = ("cases", "sources", "principles")
BUILTIN_MODES = (
    "universal_core",
    "self_mastery",
    "decision_os",
    "relationship_bond",
    "kinship_chronicle",
    "venture_decision",
    "research_inquiry",
    "knowledge_inquiry",
    "narrative_engine",
    "adr_architect",
)
KEYSTAVE_DIR_GITIGNORE = """# Derived SQLite graph + FTS5 cache (rebuildable via `keystave rebuild` or on launch)
graph.sqlite
graph.sqlite-wal
graph.sqlite-shm

# Local secrets & per-machine session state (never commit API keys)
config.toml
tray-config.json
agent-sessions/
"""


def die(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


def is_known_dataset_mode(project_dir: Path, mode_id: str | None) -> bool:
    if not mode_id:
        return False
    if mode_id in BUILTIN_MODES:
        return True
    return (project_dir / "modes" / f"{mode_id}.yml").is_file()


def load_fixtures(dataset_root: Path) -> list[dict]:
    """Reads every dataset project (id + metadata + file counts)."""
    if not dataset_root.is_dir():
        die(f"dataset directory not found: {dataset_root}")

    projects: list[dict] = []
    for project_dir in sorted(p for p in dataset_root.iterdir() if p.is_dir()):
        meta_path = project_dir / "project.json"
        if not meta_path.is_file():
            continue
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        project_id = meta.get("project_id") or project_dir.name
        mode_id = meta.get("mode")
        if not is_known_dataset_mode(project_dir, mode_id):
            die(f"{project_dir.name}: unsupported mode {mode_id!r}")
        counts = {tier: len(list((project_dir / tier).glob("*.md"))) for tier in TIERS}
        custom_modes = (
            sorted(p.stem for p in (project_dir / "modes").glob("*.yml"))
            if (project_dir / "modes").is_dir()
            else []
        )
        projects.append(
            {
                "id": project_id,
                "dir": project_dir,
                "meta": meta,
                "counts": counts,
                "custom_modes": custom_modes,
            }
        )
    if not projects:
        die(f"no dataset projects found under {dataset_root}")
    return projects


def verify_manifest(dataset_root: Path, projects: list[dict]) -> int:
    manifest_path = dataset_root / "manifest.json"
    if not manifest_path.is_file():
        die(f"manifest not found: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    declared = manifest.get("datasets", [])
    by_id = {p["id"]: p for p in projects}
    declared_ids = {entry["id"] for entry in declared}

    problems: list[str] = []
    for missing in sorted(set(by_id) - declared_ids):
        problems.append(f"dataset directory '{missing}' is missing from manifest.json")
    for extra in sorted(declared_ids - set(by_id)):
        problems.append(f"manifest entry '{extra}' has no directory under {dataset_root}")

    for entry in declared:
        pid = entry["id"]
        proj = by_id.get(pid)
        if not proj:
            continue
        if entry.get("mode") != proj["meta"].get("mode"):
            problems.append(
                f"{pid}: manifest mode {entry.get('mode')!r} != project.json {proj['meta'].get('mode')!r}"
            )
        expected = entry.get("expected", {})
        if expected.get("total_cases") != proj["counts"]["cases"]:
            problems.append(
                f"{pid}: manifest total_cases={expected.get('total_cases')} != disk cases={proj['counts']['cases']}"
            )
        if expected.get("source_files") != proj["counts"]["sources"]:
            problems.append(
                f"{pid}: manifest source_files={expected.get('source_files')} != disk sources={proj['counts']['sources']}"
            )

    if problems:
        for problem in problems:
            print(f"manifest-check: {problem}", file=sys.stderr)
        return 1
    print(
        f"manifest-check: {len(projects)} dataset(s) verified against {manifest_path.relative_to(ROOT)}",
        file=sys.stderr,
    )
    return 0


def is_ephemeral_temp_path(target: Path) -> bool:
    posix = target.resolve().as_posix()
    tmp_root = Path(tempfile.gettempdir()).resolve().as_posix()
    return (
        posix.startswith("/tmp/")
        or posix.startswith("/private/tmp/")
        or posix.startswith("/var/folders/")
        or posix.startswith("/private/var/folders/")
        or posix.startswith(tmp_root + "/")
    )


def resolve_ks_home_for_registration(target: Path, no_register: bool) -> Path | None:
    if no_register:
        return None
    env_home = os.environ.get("KEYSTAVE_HOME", "").strip()
    if env_home:
        return Path(env_home).expanduser().resolve()
    if is_ephemeral_temp_path(target):
        return None
    return (Path.home() / ".keystave").resolve()


def register_seeded_project(ks_home: Path | None, target: Path, meta: dict) -> None:
    if ks_home is None:
        return
    ks_home.mkdir(parents=True, exist_ok=True)
    projects_file = ks_home / "projects.json"
    entries: list[dict] = []
    if projects_file.is_file():
        try:
            loaded = json.loads(projects_file.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                entries = loaded
        except json.JSONDecodeError:
            entries = []

    resolved_path = str(target.resolve())
    project_id = str(meta.get("project_id") or target.name)
    record = {
        "project_id": project_id,
        "path": resolved_path,
        "name": str(meta.get("name") or project_id),
        "mode": str(meta.get("mode") or "decision_os"),
        "description": str(meta.get("description") or ""),
    }

    updated = False
    deduped: list[dict] = []
    for item in entries:
        if not isinstance(item, dict):
            continue
        if item.get("project_id") == project_id or item.get("path") == resolved_path:
            if not updated:
                deduped.append(record)
                updated = True
        else:
            deduped.append(item)
    if not updated:
        deduped.append(record)

    projects_file.write_text(
        json.dumps(deduped, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    tray_file = ks_home / "tray-config.json"
    tray_data: dict = {}
    if tray_file.is_file():
        try:
            loaded_tray = json.loads(tray_file.read_text(encoding="utf-8"))
            if isinstance(loaded_tray, dict):
                tray_data = loaded_tray
        except json.JSONDecodeError:
            tray_data = {}
    if not tray_data.get("active_project_id"):
        tray_data.setdefault("mcp_project_scope", "all")
        tray_data["active_project_id"] = project_id
        tray_file.write_text(
            json.dumps(tray_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )


def copy_dataset_into_colocated_dir(
    target: Path, project: dict, clear_existing_content: bool
) -> None:
    ks_dir = target / ".keystave"
    if clear_existing_content and target.is_dir():
        for tier in ("cases", "principles"):
            tier_dir = ks_dir / tier
            if tier_dir.is_dir():
                shutil.rmtree(tier_dir)
        for existing_md in target.glob("*.md"):
            existing_md.unlink()

    (ks_dir / "cases").mkdir(parents=True, exist_ok=True)
    (ks_dir / "principles").mkdir(parents=True, exist_ok=True)
    (ks_dir / "modes").mkdir(parents=True, exist_ok=True)

    gitignore_path = ks_dir / ".gitignore"
    if not gitignore_path.is_file():
        gitignore_path.write_text(KEYSTAVE_DIR_GITIGNORE, encoding="utf-8")

    custom_modes_dir = project["dir"] / "modes"
    if custom_modes_dir.is_dir():
        for custom_mode in sorted(custom_modes_dir.glob("*.yml")):
            shutil.copy2(custom_mode, ks_dir / "modes" / custom_mode.name)

    shutil.copy2(project["dir"] / "project.json", ks_dir / "project.json")

    for fixture in sorted((project["dir"] / "cases").glob("*.md")):
        shutil.copy2(fixture, ks_dir / "cases" / fixture.name)
    for fixture in sorted((project["dir"] / "principles").glob("*.md")):
        shutil.copy2(fixture, ks_dir / "principles" / fixture.name)
    for fixture in sorted((project["dir"] / "sources").glob("*.md")):
        shutil.copy2(fixture, target / fixture.name)

    # Drop derived index so `Vault::open` performs a clean sync from Markdown files.
    for stale_db in ks_dir.glob("graph.sqlite*"):
        stale_db.unlink()


def seed_project(
    workspace_dir: Path,
    project: dict,
    force: bool,
    dry_run: bool,
    no_register: bool,
    direct_target: Path | None = None,
) -> tuple[str, Path]:
    if direct_target is not None:
        status = "primary"
        if not dry_run:
            direct_target.mkdir(parents=True, exist_ok=True)
            copy_dataset_into_colocated_dir(direct_target, project, clear_existing_content=True)
            ks_home = resolve_ks_home_for_registration(direct_target, no_register)
            register_seeded_project(ks_home, direct_target, project["meta"])
        return status, direct_target

    target = workspace_dir / project["id"]
    if target.exists() and not force:
        return "skipped", target
    status = "replaced" if target.exists() else "created"
    if dry_run:
        return status, target

    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)
    copy_dataset_into_colocated_dir(target, project, clear_existing_content=False)
    ks_home = resolve_ks_home_for_registration(target, no_register)
    register_seeded_project(ks_home, target, project["meta"])
    return status, target


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Seed test datasets from tests/datasets/ as standalone colocated Keystave project directories.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--vault",
        default="./demo-projects",
        help="target parent directory for standalone project folders (or target vault when --as-primary is set; default: ./demo-projects)",
    )
    parser.add_argument(
        "--dataset-dir",
        default=str(DEFAULT_DATASET_ROOT),
        help="dataset corpus directory (default: tests/datasets)",
    )
    parser.add_argument(
        "--only",
        default="",
        help="comma separated project ids to seed (default: every dataset project)",
    )
    parser.add_argument(
        "--as-primary",
        default="",
        help="optional dataset id to seed directly into --vault (remaining datasets become sibling directories)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="replace project directories that already exist (destructive for that project directory)",
    )
    parser.add_argument(
        "--no-register",
        action="store_true",
        help="do not register seeded project directories in ~/.keystave/projects.json",
    )
    parser.add_argument("--list", action="store_true", help="list dataset projects and exit")
    parser.add_argument(
        "--verify-manifest",
        action="store_true",
        help="verify tests/datasets/manifest.json against the dataset directories and exit",
    )
    parser.add_argument("--dry-run", action="store_true", help="report what would happen and exit")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    dataset_root = Path(args.dataset_dir).expanduser().resolve()
    projects = load_fixtures(dataset_root)

    if args.verify_manifest:
        return verify_manifest(dataset_root, projects)

    by_id = {p["id"]: p for p in projects}
    wanted = {p.strip() for p in args.only.split(",") if p.strip()}
    if wanted:
        unknown = wanted - set(by_id)
        if unknown:
            die(f"unknown project id(s): {', '.join(sorted(unknown))}")
        projects = [p for p in projects if p["id"] in wanted]

    if args.list:
        print(f"{len(projects)} dataset project(s) in {dataset_root}:")
        for project in projects:
            counts = project["counts"]
            print(
                f"  {project['id']:<24} {project['meta']['mode']:<18} "
                f"cases={counts['cases']:>2} sources={counts['sources']:>2} "
                f"principles={counts['principles']:>2}  {project['meta']['name']}"
            )
        return 0

    vault_arg = Path(args.vault).expanduser().resolve()
    sibling_workspace = vault_arg.parent if args.as_primary else vault_arg

    print(f"workspace: {sibling_workspace}")
    seeded = 0
    if args.as_primary:
        primary_proj = by_id.get(args.as_primary)
        if not primary_proj:
            die(f"unknown --as-primary project id: {args.as_primary}")
        status, _ = seed_project(
            sibling_workspace,
            primary_proj,
            force=True,
            dry_run=args.dry_run,
            no_register=args.no_register,
            direct_target=vault_arg,
        )
        seeded += 1
        counts = primary_proj["counts"]
        detail = (
            f"cases={counts['cases']} sources={counts['sources']} principles={counts['principles']}"
        )
        print(f"  [{status:>8}] {primary_proj['id']:<24} {detail} -> {vault_arg}")
        projects = [p for p in projects if p["id"] != args.as_primary]

    for project in projects:
        status, target_dir = seed_project(
            sibling_workspace,
            project,
            args.force,
            args.dry_run,
            args.no_register,
        )
        if status != "skipped":
            seeded += 1
        counts = project["counts"]
        detail = f"cases={counts['cases']} sources={counts['sources']} principles={counts['principles']}"
        print(f"  [{status:>8}] {project['id']:<24} {detail} -> {target_dir}")

    if args.dry_run:
        print("dry-run: nothing written")
        return 0

    print(f"\n{seeded} project(s) written; skipped projects already existed (use --force to replace).")
    print("Next: launch the desktop workbench, or warm an index with")
    print(f"  cargo run -p ks -- rebuild --vault {sibling_workspace}/<project_id>")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
