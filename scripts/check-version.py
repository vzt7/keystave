#!/usr/bin/env python3
"""Verifies (or updates) SemVer version across all workspace manifests.

Usage:
    python3 scripts/check-version.py
    python3 scripts/check-version.py --tag v0.1.0
    python3 scripts/check-version.py --print
    python3 scripts/check-version.py --set 0.2.0
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
JSON_MANIFESTS = (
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
    json_path.write_text(updated, encoding="utf-8")


def collect_versions() -> dict[str, str]:
    versions = {"Cargo.toml": read_cargo_workspace_version(ROOT / "Cargo.toml")}
    for rel in JSON_MANIFESTS:
        versions[rel] = read_json_version(ROOT / rel)
    return versions


def normalize_tag(raw_tag: str) -> str:
    tag = raw_tag.strip()
    if tag.startswith("refs/tags/"):
        tag = tag[len("refs/tags/") :]
    if tag.startswith("v"):
        tag = tag[1:]
    return tag


def main() -> int:
    parser = argparse.ArgumentParser(description="Check or update Keystave manifest versions.")
    parser.add_argument("--tag", help="Verify that a git tag (e.g. v0.1.0) matches the manifests.")
    parser.add_argument("--set", dest="set_version", help="Update all manifests to this SemVer version.")
    parser.add_argument("--print", dest="print_only", action="store_true", help="Print the version and exit.")
    args = parser.parse_args()

    if args.set_version:
        target_version = normalize_tag(args.set_version)
        if not SEMVER_RE.match(target_version):
            print(f"check-version: '{target_version}' is not a valid SemVer string", file=sys.stderr)
            return 1
        write_cargo_workspace_version(ROOT / "Cargo.toml", target_version)
        for rel in JSON_MANIFESTS:
            write_json_version(ROOT / rel, target_version)

    try:
        versions = collect_versions()
    except Exception as exc:
        print(f"check-version: {exc}", file=sys.stderr)
        return 1

    unique = set(versions.values())
    if len(unique) != 1:
        details = ", ".join(f"{path}={ver}" for path, ver in versions.items())
        print(f"check-version: mismatched versions across manifests ({details})", file=sys.stderr)
        return 1

    version = next(iter(unique))
    if not SEMVER_RE.match(version):
        print(f"check-version: '{version}' is not a valid SemVer string", file=sys.stderr)
        return 1

    if args.tag:
        expected = normalize_tag(args.tag)
        if expected != version:
            print(
                f"check-version: tag '{args.tag}' resolves to '{expected}', "
                f"but manifests declare '{version}'",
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
