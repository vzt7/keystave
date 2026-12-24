#!/usr/bin/env python3
"""Assembles a Tauri v2 updater manifest for one desktop edition.

Called by `.github/workflows/release.yml` in `publish-release` after all matrix
`build-artifacts` jobs finish. Each edition has a separate manifest
(`latest.json` or `latest-bundled.json`) and every `{os}-{arch}-{installer}` + `{os}-{arch}` target key
(`darwin-*`, `windows-*-nsis` / `msi`, `linux-*-deb` / `rpm`) is populated.

Usage:
    python3 scripts/build-updater-manifest.py --self-test
    python3 scripts/build-updater-manifest.py \
        --assets-dir release-assets \
        --repo vzt7/keystave \
        --tag v0.2.0 \
        --version 0.2.0 \
        --output release-assets/latest.json
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
from urllib.parse import quote


def classify_updater_asset(asset_name: str) -> tuple[list[str], list[str]]:
    """Returns `(primary_keys, fallback_keys)` for a signed Tauri bundle asset.

    `primary_keys` always win; `fallback_keys` (`{os}-{arch}`) are written only
    when no higher-priority installer for that `{os}-{arch}` claimed them (NSIS
    wins over MSI on Windows; DEB wins over RPM on Linux).
    """
    lower = asset_name.lower()

    if lower.endswith(("_aarch64.app.tar.gz", "_arm64.app.tar.gz")):
        return (["darwin-aarch64-app", "darwin-aarch64"], [])
    if lower.endswith("_x64.app.tar.gz") or lower.endswith("_x86_64.app.tar.gz"):
        return (["darwin-x86_64-app", "darwin-x86_64"], [])

    if lower.endswith(("_x64-setup.exe", "_x64-setup.nsis.zip")):
        return (["windows-x86_64-nsis", "windows-x86_64"], [])
    if ("_x64" in lower or ".x64." in lower) and lower.endswith((".msi", ".msi.zip")):
        return (["windows-x86_64-msi"], ["windows-x86_64"])
    if lower.endswith(("_arm64-setup.exe", "_arm64-setup.nsis.zip")):
        return (["windows-aarch64-nsis", "windows-aarch64"], [])
    if ("_arm64" in lower or "_aarch64" in lower) and lower.endswith((".msi", ".msi.zip")):
        return (["windows-aarch64-msi"], ["windows-aarch64"])

    if lower.endswith(("_amd64.deb", "_x86_64.deb")):
        return (["linux-x86_64-deb", "linux-x86_64"], [])
    if lower.endswith((".x86_64.rpm", "_x86_64.rpm")):
        return (["linux-x86_64-rpm"], ["linux-x86_64"])
    if lower.endswith(("_arm64.deb", "_aarch64.deb")):
        return (["linux-aarch64-deb", "linux-aarch64"], [])
    if lower.endswith((".aarch64.rpm", "_aarch64.rpm")):
        return (["linux-aarch64-rpm"], ["linux-aarch64"])

    return ([], [])


def build_manifest(
    assets_dir: Path,
    repo: str,
    tag: str,
    version: str,
    notes: str | None = None,
    pub_date: str | None = None,
    bundled: bool = False,
) -> dict[str, object] | None:
    # Rebuild only from the current files. Reused drafts can still contain
    # stale manifests and signatures from an earlier attempt.
    platforms: dict[str, dict[str, str]] = {}
    fallback_candidates: list[tuple[str, dict[str, str]]] = []
    for sig_path in sorted(assets_dir.glob("*.sig")):
        asset_name = sig_path.name[: -len(".sig")]
        if asset_name.startswith("bundled-") != bundled:
            continue
        asset_path = assets_dir / asset_name
        if not asset_path.is_file():
            continue
        signature = sig_path.read_text(encoding="utf-8").strip()
        if not signature:
            continue
        primary_keys, fallback_keys = classify_updater_asset(asset_name)
        if not primary_keys and not fallback_keys:
            continue
        url = f"https://github.com/{repo}/releases/download/{quote(tag)}/{quote(asset_name)}"
        entry = {"signature": signature, "url": url}
        for key in primary_keys:
            platforms[key] = entry
        for key in fallback_keys:
            fallback_candidates.append((key, entry))

    for key, entry in fallback_candidates:
        platforms.setdefault(key, entry)

    if not platforms:
        return None

    resolved_notes = (notes or "").strip() or f"Keystave {tag} — https://github.com/{repo}/releases/tag/{tag}"
    resolved_pub_date = pub_date or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    return {
        "version": version.lstrip("v"),
        "notes": resolved_notes,
        "pub_date": resolved_pub_date,
        "platforms": dict(sorted(platforms.items())),
    }


def run_self_test() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        sample_assets = {
            "Keystave_0.2.0_aarch64.app.tar.gz": "SIG_MAC_ARM",
            "Keystave_0.2.0_x64.app.tar.gz": "SIG_MAC_X64",
            "Keystave_0.2.0_x64-setup.exe": "SIG_WIN_X64_NSIS",
            "Keystave_0.2.0_x64_en-US.msi": "SIG_WIN_X64_MSI",
            "Keystave_0.2.0_arm64-setup.exe": "SIG_WIN_ARM64_NSIS",
            "Keystave_0.2.0_amd64.deb": "SIG_LINUX_X64_DEB",
            "Keystave-0.2.0-1.x86_64.rpm": "SIG_LINUX_X64_RPM",
            "Keystave_0.2.0_arm64.deb": "SIG_LINUX_ARM64_DEB",
            "Keystave-0.2.0-1.aarch64.rpm": "SIG_LINUX_ARM64_RPM",
        }
        for name, sig in sample_assets.items():
            (root / name).write_bytes(b"binary")
            (root / f"{name}.sig").write_text(sig + "\n", encoding="utf-8")

        (root / "latest.json").write_text(
            json.dumps({"platforms": {"stale": {"url": "bad", "signature": "bad"}}}), encoding="utf-8"
        )
        assert build_manifest(root, "vzt7/keystave", "v0.2.0", "0.2.0", bundled=True) is None
        for name, sig in sample_assets.items():
            name = "bundled-" + name.replace("_en-US", "").replace("-0.2.0-1.", "_0.2.0_")
            (root / name).write_bytes(b"bundled")
            (root / f"{name}.sig").write_text("BUNDLED_" + sig, encoding="utf-8")

        manifest = build_manifest(
            assets_dir=root,
            repo="vzt7/keystave",
            tag="v0.2.0",
            version="0.2.0",
            notes="Release highlights",
            pub_date="2026-11-16T00:00:00Z",
        )
        assert manifest is not None
        assert manifest["version"] == "0.2.0"
        assert manifest["notes"] == "Release highlights"
        platforms = manifest["platforms"]
        assert isinstance(platforms, dict)
        expected_sigs = {
            "darwin-aarch64": "SIG_MAC_ARM",
            "darwin-aarch64-app": "SIG_MAC_ARM",
            "darwin-x86_64": "SIG_MAC_X64",
            "darwin-x86_64-app": "SIG_MAC_X64",
            "windows-x86_64": "SIG_WIN_X64_NSIS",
            "windows-x86_64-nsis": "SIG_WIN_X64_NSIS",
            "windows-x86_64-msi": "SIG_WIN_X64_MSI",
            "windows-aarch64": "SIG_WIN_ARM64_NSIS",
            "windows-aarch64-nsis": "SIG_WIN_ARM64_NSIS",
            "linux-x86_64": "SIG_LINUX_X64_DEB",
            "linux-x86_64-deb": "SIG_LINUX_X64_DEB",
            "linux-x86_64-rpm": "SIG_LINUX_X64_RPM",
            "linux-aarch64": "SIG_LINUX_ARM64_DEB",
            "linux-aarch64-deb": "SIG_LINUX_ARM64_DEB",
            "linux-aarch64-rpm": "SIG_LINUX_ARM64_RPM",
        }
        assert set(platforms.keys()) == set(expected_sigs.keys()), platforms.keys()
        for key, expected_sig in expected_sigs.items():
            assert platforms[key]["signature"] == expected_sig, (key, platforms[key])
            assert platforms[key]["url"].startswith(
                "https://github.com/vzt7/keystave/releases/download/v0.2.0/"
            )
        bundled = build_manifest(root, "vzt7/keystave", "v0.2.0", "0.2.0", bundled=True)
        assert bundled and set(bundled["platforms"]) == set(expected_sigs)
        for key, entry in bundled["platforms"].items():
            assert entry["signature"] == "BUNDLED_" + expected_sigs[key]
            assert "/bundled-Keystave_" in entry["url"]
        assert all("/bundled-" not in p["url"] for p in platforms.values())
        (root / "bundled-Keystave_0.2.0_x64-setup.exe.sig").unlink()
        fallback = build_manifest(root, "vzt7/keystave", "v0.2.0", "0.2.0", bundled=True)
        assert fallback["platforms"]["windows-x86_64"]["signature"] == "BUNDLED_SIG_WIN_X64_MSI"
    print("build-updater-manifest: self-test ok", file=sys.stderr)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Build Tauri v2 latest.json updater manifest.")
    parser.add_argument("--self-test", action="store_true", help="Run deterministic unit check.")
    parser.add_argument("--bundled", action="store_true", help="Include only the model-included edition.")
    parser.add_argument("--require-complete", action="store_true", help="Require all signed release targets.")
    parser.add_argument("--assets-dir", type=Path, help="Directory holding release assets + .sig files.")
    parser.add_argument("--repo", help="GitHub owner/repo, e.g. vzt7/keystave.")
    parser.add_argument("--tag", help="Release git tag, e.g. v0.2.0.")
    parser.add_argument("--version", help="SemVer version string, e.g. 0.2.0.")
    parser.add_argument("--notes", help="Optional release notes string.")
    parser.add_argument("--output", type=Path, help="Output path for latest.json.")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    if not (args.assets_dir and args.repo and args.tag and args.version and args.output):
        parser.error("--assets-dir, --repo, --tag, --version, and --output are required")

    manifest = build_manifest(
        assets_dir=args.assets_dir,
        repo=args.repo,
        tag=args.tag,
        version=args.version,
        notes=args.notes,
        bundled=args.bundled,
    )
    if args.require_complete:
        expected = {
            f"{os}-{arch}-{installer}"
            for os, installer in [("darwin", "app"), ("windows", "nsis"), ("linux", "deb"), ("linux", "rpm")]
            for arch in ("aarch64", "x86_64")
        } | {"windows-x86_64-msi"}
        missing = expected.difference(manifest["platforms"] if manifest else ())
        if missing:
            parser.error(f"Missing signed targets for {args.output.name}: {sorted(missing)}")
    if manifest is None:
        print("build-updater-manifest: no signed updater assets found; skipping latest.json", file=sys.stderr)
        return 0

    args.output.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"build-updater-manifest: wrote {args.output} ({len(manifest['platforms'])} target keys)",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
