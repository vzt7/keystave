#!/usr/bin/env python3
"""Seed mock projects into an existing Keystone vault.

One-shot fixture loader: it copies the Markdown corpus in `scripts/mock-data/` into
`<vault>/.keystone/projects/<project_id>/` and nothing else — no app code, no compiled
seeding, no Rust changes. The desktop host discovers projects purely by that directory
layout (`.keystone/project.json`), and `Vault::open` rebuilds `graph.sqlite` on first open
because the script never writes a database.

Usage:
    python3 scripts/seed-mock-data.py --list
    python3 scripts/seed-mock-data.py --vault ./demo-vault
    python3 scripts/seed-mock-data.py --vault ./demo-vault --only proj-stress-mesh
    python3 scripts/seed-mock-data.py --vault ./demo-vault --force   # replace existing mock projects

The vault must be initialized first (`cargo run -p ks -- init <vault>`, or simply start the
desktop app once) so that `.keystone/config.toml` and the mode schemas exist.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
FIXTURE_ROOT = SCRIPT_DIR / "mock-data"
TIERS = ("cases", "sources", "principles")
VALID_MODES = ("decision_os", "adr_architect", "narrative_engine")


def die(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


def load_fixtures() -> list[dict]:
    """Reads every fixture project (id + metadata + file counts)."""
    if not FIXTURE_ROOT.is_dir():
        die(f"fixture directory not found: {FIXTURE_ROOT}")

    projects: list[dict] = []
    for project_dir in sorted(p for p in FIXTURE_ROOT.iterdir() if p.is_dir()):
        meta_path = project_dir / "project.json"
        if not meta_path.is_file():
            continue
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        project_id = meta.get("project_id") or project_dir.name
        if meta.get("mode") not in VALID_MODES:
            die(f"{project_dir.name}: unsupported mode {meta.get('mode')!r}")
        counts = {tier: len(list((project_dir / tier).glob("*.md"))) for tier in TIERS}
        projects.append({"id": project_id, "dir": project_dir, "meta": meta, "counts": counts})
    if not projects:
        die(f"no fixture projects found under {FIXTURE_ROOT}")
    return projects


def validate_vault(vault: Path) -> None:
    if not (vault / ".keystone").is_dir():
        die(
            f"{vault} is not an initialized Keystone vault.\n"
            f"       Run `cargo run -p ks -- init {vault}` (or start the desktop app on it) first."
        )
    missing = [m for m in VALID_MODES if not (vault / ".keystone" / "modes" / f"{m}.yml").is_file()]
    if missing:
        die(f"{vault}/.keystone/modes is missing {', '.join(missing)} — initialize the vault first.")


def seed_project(vault: Path, project: dict, force: bool, dry_run: bool) -> str:
    target = vault / ".keystone" / "projects" / project["id"]
    if target.exists() and not force:
        return "skipped"
    status = "replaced" if target.exists() else "created"
    if dry_run:
        return status

    if target.exists():
        shutil.rmtree(target)

    for tier in TIERS:
        (target / tier).mkdir(parents=True, exist_ok=True)
    # The project needs its own config + mode schemas to be parseable on its own.
    (target / ".keystone" / "modes").mkdir(parents=True, exist_ok=True)
    for shared in ("config.toml",):
        source = vault / ".keystone" / shared
        if source.is_file():
            shutil.copy2(source, target / ".keystone" / shared)
    for mode_file in (vault / ".keystone" / "modes").glob("*.yml"):
        shutil.copy2(mode_file, target / ".keystone" / "modes" / mode_file.name)

    shutil.copy2(project["dir"] / "project.json", target / ".keystone" / "project.json")
    for tier in TIERS:
        for fixture in sorted((project["dir"] / tier).glob("*.md")):
            shutil.copy2(fixture, target / tier / fixture.name)

    # No derived index: `Vault::open` performs a full sync when `graph.sqlite` is absent.
    for stale_db in (target / ".keystone").glob("graph.sqlite*"):
        stale_db.unlink()

    return status


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Seed mock projects into an existing Keystone vault (fixtures only).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--vault",
        default="./demo-vault",
        help="target vault root (default: ./demo-vault)",
    )
    parser.add_argument(
        "--only",
        default="",
        help="comma separated project ids to seed (default: every fixture project)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="replace mock projects that already exist (destructive for that project directory)",
    )
    parser.add_argument("--list", action="store_true", help="list fixture projects and exit")
    parser.add_argument("--dry-run", action="store_true", help="report what would happen and exit")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    projects = load_fixtures()
    wanted = {p.strip() for p in args.only.split(",") if p.strip()}
    if wanted:
        unknown = wanted - {p["id"] for p in projects}
        if unknown:
            die(f"unknown project id(s): {', '.join(sorted(unknown))}")
        projects = [p for p in projects if p["id"] in wanted]

    if args.list:
        print(f"{len(projects)} mock project(s) in {FIXTURE_ROOT}:")
        for project in projects:
            counts = project["counts"]
            print(
                f"  {project['id']:<22} {project['meta']['mode']:<17} "
                f"cases={counts['cases']:>2} sources={counts['sources']:>2} "
                f"principles={counts['principles']:>2}  {project['meta']['name']}"
            )
        return 0

    vault = Path(args.vault).expanduser().resolve()
    validate_vault(vault)

    print(f"vault: {vault}")
    seeded = 0
    for project in projects:
        status = seed_project(vault, project, args.force, args.dry_run)
        if status != "skipped":
            seeded += 1
        counts = project["counts"]
        detail = f"cases={counts['cases']} sources={counts['sources']} principles={counts['principles']}"
        print(f"  [{status:>8}] {project['id']:<22} {detail}")

    if args.dry_run:
        print("dry-run: nothing written")
        return 0

    print(f"\n{seeded} project(s) written; skipped projects already existed (use --force to replace).")
    print("Next: open the workbench on this vault, or warm the index with")
    print(f"  cargo run -p ks -- rebuild --vault {vault}/.keystone/projects/<project_id>")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
