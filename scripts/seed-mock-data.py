#!/usr/bin/env python3
"""Seed test datasets into an existing Keystave vault.

Dataset loader for `tests/datasets/`: copies selected project directories into
`<vault>/.keystave/projects/<project_id>/` (or into `<vault>/` directly with `--as-primary`)
and nothing else — no app code, no compiled seeding. The desktop host and CLI discover
projects purely by `.keystave/project.json`, and `Vault::open` builds `graph.sqlite` on first
open because the script never writes a database.

Usage:
    python3 scripts/seed-mock-data.py --list
    python3 scripts/seed-mock-data.py --verify-manifest
    python3 scripts/seed-mock-data.py --vault ./demo-vault
    python3 scripts/seed-mock-data.py --vault ./demo-vault --only ds-adr-incident,proj-stress-mesh
    python3 scripts/seed-mock-data.py --vault ./demo-vault --force   # replace existing projects

The vault must be initialized first (`cargo run -p ks -- init <vault>`, or simply start the
desktop app once) so that `.keystave/config.toml` and the built-in mode schemas exist.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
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
        custom_modes = sorted(p.stem for p in (project_dir / "modes").glob("*.yml")) if (project_dir / "modes").is_dir() else []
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
    print(f"manifest-check: {len(projects)} dataset(s) verified against {manifest_path.relative_to(ROOT)}", file=sys.stderr)
    return 0


def validate_vault(vault: Path) -> None:
    if not (vault / ".keystave").is_dir():
        die(
            f"{vault} is not an initialized Keystave vault.\n"
            f"       Run `cargo run -p ks -- init {vault}` (or start the desktop app on it) first."
        )
    missing = [m for m in BUILTIN_MODES if not (vault / ".keystave" / "modes" / f"{m}.yml").is_file()]
    if missing:
        die(f"{vault}/.keystave/modes is missing {', '.join(missing)} — initialize the vault first.")


def copy_dataset_into_vault_root(source_vault: Path, target: Path, project: dict, clear_existing_tiers: bool) -> None:
    if clear_existing_tiers:
        for tier in TIERS:
            tier_dir = target / tier
            if tier_dir.is_dir():
                shutil.rmtree(tier_dir)

    for tier in TIERS:
        (target / tier).mkdir(parents=True, exist_ok=True)
    (target / ".keystave" / "modes").mkdir(parents=True, exist_ok=True)

    if target != source_vault:
        for shared in ("config.toml",):
            source = source_vault / ".keystave" / shared
            if source.is_file():
                shutil.copy2(source, target / ".keystave" / shared)
        for mode_file in (source_vault / ".keystave" / "modes").glob("*.yml"):
            shutil.copy2(mode_file, target / ".keystave" / "modes" / mode_file.name)

    custom_modes_dir = project["dir"] / "modes"
    if custom_modes_dir.is_dir():
        for custom_mode in sorted(custom_modes_dir.glob("*.yml")):
            shutil.copy2(custom_mode, target / ".keystave" / "modes" / custom_mode.name)

    shutil.copy2(project["dir"] / "project.json", target / ".keystave" / "project.json")
    for tier in TIERS:
        for fixture in sorted((project["dir"] / tier).glob("*.md")):
            shutil.copy2(fixture, target / tier / fixture.name)

    # Drop derived index so `Vault::open` performs a clean sync from Markdown files.
    for stale_db in (target / ".keystave").glob("graph.sqlite*"):
        stale_db.unlink()


def seed_project(vault: Path, project: dict, force: bool, dry_run: bool, as_primary: bool = False) -> str:
    if as_primary:
        status = "primary"
        if not dry_run:
            copy_dataset_into_vault_root(vault, vault, project, clear_existing_tiers=True)
        return status

    target = vault / ".keystave" / "projects" / project["id"]
    if target.exists() and not force:
        return "skipped"
    status = "replaced" if target.exists() else "created"
    if dry_run:
        return status

    if target.exists():
        shutil.rmtree(target)
    copy_dataset_into_vault_root(vault, target, project, clear_existing_tiers=False)
    return status


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Seed test datasets from tests/datasets/ into an existing Keystave vault.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--vault",
        default="./demo-vault",
        help="target vault root (default: ./demo-vault)",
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
        help="optional dataset id to seed directly into the primary vault root (replaces starter tutorial)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="replace projects that already exist (destructive for that project directory)",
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

    vault = Path(args.vault).expanduser().resolve()
    validate_vault(vault)

    print(f"vault: {vault}")
    seeded = 0
    if args.as_primary:
        primary_proj = by_id.get(args.as_primary)
        if not primary_proj:
            die(f"unknown --as-primary project id: {args.as_primary}")
        status = seed_project(vault, primary_proj, force=True, dry_run=args.dry_run, as_primary=True)
        seeded += 1
        counts = primary_proj["counts"]
        detail = f"cases={counts['cases']} sources={counts['sources']} principles={counts['principles']}"
        print(f"  [{status:>8}] {primary_proj['id']:<24} {detail}")
        projects = [p for p in projects if p["id"] != args.as_primary]

    for project in projects:
        status = seed_project(vault, project, args.force, args.dry_run)
        if status != "skipped":
            seeded += 1
        counts = project["counts"]
        detail = f"cases={counts['cases']} sources={counts['sources']} principles={counts['principles']}"
        print(f"  [{status:>8}] {project['id']:<24} {detail}")

    if args.dry_run:
        print("dry-run: nothing written")
        return 0

    print(f"\n{seeded} project(s) written; skipped projects already existed (use --force to replace).")
    print("Next: open the workbench on this vault, or warm the index with")
    print(f"  cargo run -p ks -- rebuild --vault {vault}/.keystave/projects/<project_id>")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
