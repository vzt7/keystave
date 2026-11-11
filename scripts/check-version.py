#!/usr/bin/env python3
"""Reads, syncs, or updates the workspace version from root package.json.

Usage:
    python3 scripts/check-version.py            # validate package.json SemVer
    python3 scripts/check-version.py --print    # print package.json version (e.g. 0.1.0)
    python3 scripts/check-version.py --sync     # sync Cargo.toml / desktop / tauri.conf.json from package.json
    python3 scripts/check-version.py --set 0.2.0 # set version across all manifests
    python3 scripts/check-version.py --strict   # fail if any manifest differs from package.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
ROOT_PACKAGE_JSON = ROOT / "package.json"
DERIVED_JSON_MANIFESTS = (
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
    return match.group(1)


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


def read_json_version(json_path: Path) -> str:
    data = json.loads(json_path.read_text(encoding="utf-8"))
    version = data.get("version")
    if not isinstance(version, str) or not version:
        raise ValueError(f"{json_path.relative_to(ROOT)}: missing string 'version'")
    return version


def write_json_version(json_path: Path, new_version: str) -> None:
    text = json_path.read_text(encoding="utf-8")
    updated, count = re.subn(
        r'^(\s*"version"\s*:\s*")[^"]+(")',
        rf"\g<1>{new_version}\g<2>",
        text,
        count=1,
        flags=re.M,
    )
    if count != 1:
        raise ValueError(f"{json_path.relative_to(ROOT)}: failed to update version field")
    if updated != text:
        json_path.write_text(updated, encoding="utf-8")


def collect_versions() -> dict[str, str]:
    versions = {
        "package.json": read_json_version(ROOT_PACKAGE_JSON),
        "Cargo.toml": read_cargo_workspace_version(ROOT / "Cargo.toml"),
    }
    for rel in DERIVED_JSON_MANIFESTS:
        versions[rel] = read_json_version(ROOT / rel)
    return versions


def normalize_version(raw: str) -> str:
    ver = raw.strip()
    if ver.startswith("refs/tags/"):
        ver = ver[len("refs/tags/") :]
    if ver.startswith("v"):
        ver = ver[1:]
    return ver


def sync_from_version(target_version: str) -> None:
    write_json_version(ROOT_PACKAGE_JSON, target_version)
    write_cargo_workspace_version(ROOT / "Cargo.toml", target_version)
    for rel in DERIVED_JSON_MANIFESTS:
        write_json_version(ROOT / rel, target_version)


def main() -> int:
    parser = argparse.ArgumentParser(description="Read or sync Keystave version from package.json.")
    parser.add_argument("--tag", help="Verify that a git tag (e.g. v0.1.0) matches package.json.")
    parser.add_argument("--set", dest="set_version", help="Update package.json and all manifests to this version.")
    parser.add_argument(
        "--sync",
        action="store_true",
        help="Sync Cargo.toml, apps/desktop/package.json, and tauri.conf.json from root package.json.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Fail if any secondary manifest differs from root package.json.",
    )
    parser.add_argument("--print", dest="print_only", action="store_true", help="Print package.json version and exit.")
    args = parser.parse_args()

    try:
        if args.set_version:
            target = normalize_version(args.set_version)
            if not SEMVER_RE.match(target):
                print(f"check-version: '{target}' is not a valid SemVer string", file=sys.stderr)
                return 1
            sync_from_version(target)

        primary = read_json_version(ROOT_PACKAGE_JSON).strip()
        if not SEMVER_RE.match(primary):
            print(f"check-version: package.json version '{primary}' is not valid SemVer", file=sys.stderr)
            return 1

        if args.sync:
            sync_from_version(primary)

        versions = collect_versions()
    except Exception as exc:
        print(f"check-version: {exc}", file=sys.stderr)
        return 1

    drifted = {path: ver for path, ver in versions.items() if ver != primary}
    if drifted and args.strict:
        details = ", ".join(f"{path}={ver}" for path, ver in versions.items())
        print(f"check-version: mismatched versions across manifests ({details})", file=sys.stderr)
        return 1

    if args.tag:
        expected = normalize_version(args.tag)
        if expected != primary:
            print(
                f"check-version: tag '{args.tag}' resolves to '{expected}', "
                f"but package.json declares '{primary}'",
                file=sys.stderr,
            )
            return 1

    if args.print_only:
        print(primary)
    elif drifted:
        drift_msg = ", ".join(f"{p}={v}" for p, v in drifted.items())
        print(
            f"check-version: package.json={primary} (note: secondary manifests differ: {drift_msg}; use --sync)",
            file=sys.stderr,
        )
    else:
        print(f"check-version: ok ({primary})", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
