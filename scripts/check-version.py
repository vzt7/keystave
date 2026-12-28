#!/usr/bin/env python3
"""Validates or updates Keystave's single-source version in root Cargo.toml.

Root Cargo.toml ([workspace.package] version) is the sole version declaration
across the repository. All Rust crates inherit `version.workspace = true`, and
JSON manifests (`package.json`, `apps/desktop/package.json`, `tauri.conf.json`)
omit `"version"` so version numbers never drift out of sync.

Usage:
    python3 scripts/check-version.py              # validate single-source SemVer
    python3 scripts/check-version.py --print      # print version (e.g. 0.1.0)
    python3 scripts/check-version.py --set 0.2.0  # update Cargo.toml version
    python3 scripts/check-version.py --tag v0.1.0 # verify git tag matches Cargo.toml
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CARGO_TOML = ROOT / "Cargo.toml"
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")

MEMBER_CARGO_TOMLS = (
    "crates/keystave-core/Cargo.toml",
    "crates/keystave-renderer/Cargo.toml",
    "crates/ks/Cargo.toml",
    "apps/desktop/model-catalog/Cargo.toml",
    "apps/desktop/src-tauri/Cargo.toml",
)

VERSIONLESS_JSON_MANIFESTS = (
    "package.json",
    "apps/desktop/package.json",
    "apps/desktop/src-tauri/tauri.conf.json",
)


def read_cargo_workspace_version(cargo_toml: Path) -> str:
    text = cargo_toml.read_text(encoding="utf-8")
    section = re.search(r"^\[workspace\.package\](.*?)(?=^\[|\Z)", text, flags=re.M | re.S)
    if not section:
        raise ValueError(f"{cargo_toml.relative_to(ROOT)}: missing [workspace.package] section")
    match = re.search(r'^version\s*=\s*"([^"]+)"', section.group(1), flags=re.M)
    if not match:
        raise ValueError(f"{cargo_toml.relative_to(ROOT)}: missing version in [workspace.package]")
    return match.group(1).strip()


def write_cargo_workspace_version(cargo_toml: Path, new_version: str) -> None:
    text = cargo_toml.read_text(encoding="utf-8")
    section = re.search(r"^\[workspace\.package\](.*?)(?=^\[|\Z)", text, flags=re.M | re.S)
    if not section:
        raise ValueError(f"{cargo_toml.relative_to(ROOT)}: missing [workspace.package] section")
    updated_section, count = re.subn(
        r'^(version\s*=\s*")[^"]+(")',
        rf"\g<1>{new_version}\g<2>",
        section.group(1),
        count=1,
        flags=re.M,
    )
    if count != 1:
        raise ValueError(f"{cargo_toml.relative_to(ROOT)}: failed to update workspace version")
    updated = text[: section.start(1)] + updated_section + text[section.end(1) :]
    if updated != text:
        cargo_toml.write_text(updated, encoding="utf-8")


def verify_single_source_invariants() -> list[str]:
    problems: list[str] = []
    for rel in MEMBER_CARGO_TOMLS:
        path = ROOT / rel
        text = path.read_text(encoding="utf-8")
        pkg = re.search(r"^\[package\](.*?)(?=^\[|\Z)", text, flags=re.M | re.S)
        if not pkg or not re.search(r"^version\.workspace\s*=\s*true\b", pkg.group(1), flags=re.M):
            problems.append(f"{rel}: [package] must inherit `version.workspace = true`")

    for rel in VERSIONLESS_JSON_MANIFESTS:
        path = ROOT / rel
        data = json.loads(path.read_text(encoding="utf-8"))
        if "version" in data:
            problems.append(
                f"{rel}: unexpected duplicate 'version' field ({data['version']!r}); "
                "root Cargo.toml is the single source of truth"
            )
    return problems


def normalize_version(raw: str) -> str:
    ver = raw.strip()
    if ver.startswith("refs/tags/"):
        ver = ver[len("refs/tags/") :]
    if ver.startswith("v"):
        ver = ver[1:]
    return ver


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Read, validate, or update Keystave's single-source version in Cargo.toml."
    )
    parser.add_argument("--tag", help="Verify that a git tag (e.g. v0.1.0) matches Cargo.toml.")
    parser.add_argument("--set", dest="set_version", help="Update [workspace.package] version in Cargo.toml.")
    parser.add_argument("--print", dest="print_only", action="store_true", help="Print Cargo.toml version and exit.")
    args = parser.parse_args()

    try:
        if args.set_version:
            target = normalize_version(args.set_version)
            if not SEMVER_RE.match(target):
                print(f"check-version: '{target}' is not a valid SemVer string", file=sys.stderr)
                return 1
            write_cargo_workspace_version(CARGO_TOML, target)

        version = read_cargo_workspace_version(CARGO_TOML)
        if not SEMVER_RE.match(version):
            print(f"check-version: Cargo.toml version '{version}' is not valid SemVer", file=sys.stderr)
            return 1

        problems = verify_single_source_invariants()
    except Exception as exc:
        print(f"check-version: {exc}", file=sys.stderr)
        return 1

    if problems:
        for problem in problems:
            print(f"check-version: {problem}", file=sys.stderr)
        return 1

    if args.tag:
        expected = normalize_version(args.tag)
        if expected != version:
            print(
                f"check-version: tag '{args.tag}' resolves to '{expected}', "
                f"but Cargo.toml declares '{version}'",
                file=sys.stderr,
            )
            return 1

    if args.print_only:
        print(version)
    else:
        print(f"check-version: ok ({version})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
