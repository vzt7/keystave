#!/usr/bin/env python3
"""Render the Downloads section from the assets actually uploaded to a GitHub draft."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote

# All desktop installers and CLI archives share the same optional E5 package.
MODEL = "keystave-e5-small-w4a8-win-v1.zip"
ROWS = (
    ("**macOS** Apple Silicon (arm64)", "aarch64-apple-darwin", ("DMG",)),
    ("**macOS** Intel (x86_64)", "x86_64-apple-darwin", ("DMG",)),
    ("**Windows** x64 (x86_64)", "x86_64-pc-windows-msvc", ("EXE", "MSI")),
    ("**Windows** ARM64 (aarch64)", "aarch64-pc-windows-msvc", ("EXE",)),
    ("**Linux** x86_64 (amd64)", "x86_64-unknown-linux-gnu", ("DEB", "RPM")),
    ("**Linux** aarch64 (arm64)", "aarch64-unknown-linux-gnu", ("DEB", "RPM")),
)
LINK_GAP = "&nbsp;" * 3
START = "<!-- keystave-downloads:start -->"
END = "<!-- keystave-downloads:end -->"
# Recognize only the old generated table and its checksum line in reused drafts.
LEGACY = re.compile(
    r"^### Downloads\r?\n\r?\n\| Platform \| Architecture \| Desktop Workbench \| CLI & Headless MCP .*\n"
    r"(?:\| .*\n){7}\r?\n> \*\*Checksums:\*\* [^\n]*SHA256SUMS\.txt[^\n]*",
    re.MULTILINE,
)


def render(release: dict, repo: str, tag: str) -> str:
    if release["tag_name"] != tag or not tag.startswith("v"):
        raise ValueError(f"Expected release {tag}, got {release['tag_name']}")
    # Draft browser_download_url fields can contain an ephemeral 'untagged-' path.
    base = f"https://github.com/{repo}/releases/download/{quote(tag, safe='')}/"
    assets = {
        a["name"]: a["size"] for a in release["assets"]
        if a.get("state", "uploaded") == "uploaded" and a["size"] > 0
    }
    if MODEL not in assets:
        raise ValueError(f"Missing model package at the exact download path {MODEL}")
    if any(name.startswith("bundled-Keystave_") for name in assets):
        raise ValueError("Draft still contains obsolete desktop bundles")

    def link(pattern: str, label: str, show_size: bool = True) -> str:
        matches = [n for n in assets if re.fullmatch(pattern, n, re.IGNORECASE)]
        if len(matches) != 1:
            raise ValueError(f"Expected one uploaded asset matching {pattern}, found {matches}")
        name = matches[0]
        if show_size:
            label += f"&nbsp;({assets[name] / 2**20:.1f}&nbsp;MiB)"
        return f"[{label}]({base}{quote(name, safe='')})"

    lines = [
        START, "### Downloads", "",
        "Keystave uses one on-demand desktop installer per platform and format. "
        "Keyword search works without downloading a model.",
        "",
        "For local semantic matching, import the " + link(re.escape(MODEL), "E5 model ZIP")
        + " in **Settings → Plugins → Semantic Recall**. The same ZIP works on all platforms.",
        "",
        "Automatic updates and in-app E5 downloads require public access. "
        "If this release requires sign-in, use an authorized GitHub account to download "
        "the installer and ZIP here, then run the installer and import the ZIP.",
        "",
        "For offline upgrades from a desktop with an included model, save the E5 ZIP before updating. "
        "Auto-organize still uses your separately configured agent model.",
        "",
        "| Platform | Desktop (on demand) | CLI & MCP |",
        "| :--- | :--- | :--- |",
    ]
    # The Tauri action normalizes '+' in build metadata to a dot in asset names.
    version = re.escape(tag[1:]).replace(r"\+", "[+.]")
    for platform, target, formats in ROWS:
        arch = r"(?:aarch64|arm64)" if target.startswith("aarch64") else r"(?:x64|x86_64|amd64)"
        cells = [platform.replace(" ", "&nbsp;")]
        links = []
        for fmt in formats:
            # Tauri's native RPM uses Keystave-version-release.arch.rpm.
            # The action also emits Keystave_version_arch.rpm for renamed assets.
            suffix = {
                "RPM": rf"(?:-\d+\.|_){arch}",
                "EXE": rf"_{arch}-setup",
                "MSI": rf"_{arch}(?:_[a-z]+-[a-z]+)?",
            }.get(fmt, rf"_{arch}")
            links.append(link(rf"Keystave[_-]{version}{suffix}\.{fmt}", fmt.lower()))
        cells.append(LINK_GAP.join(links))
        ext = "zip" if "windows" in target else "tar.gz"
        cells.append(link(re.escape(f"keystave-cli-{tag}-{target}.{ext}"), ext))
        lines.append("| " + " | ".join(cells) + " |")
    lines.extend(["", "Verify downloads with the " + link(r"SHA256SUMS\.txt", "SHA-256 checksums", False) + ".", END])
    section = "\n".join(lines)
    body = release.get("body") or ""
    if START in body or END in body:
        if body.count(START) != 1 or body.count(END) != 1 or body.index(START) > body.index(END):
            raise ValueError("Malformed Downloads markers in release body")
        return body.partition(START)[0] + section + body.partition(END)[2]
    if LEGACY.search(body):
        return LEGACY.sub(lambda _: section, body, count=1)
    return section + ("\n\n" + body if body else "\n")


def self_test() -> None:
    tag = "v0.2.0-rc.1+build"
    version = tag[1:]
    names = ["SHA256SUMS.txt", MODEL]
    stem = f"Keystave_{version}"
    names += [stem + suffix for suffix in (
        "_aarch64.dmg", "_x64.dmg", "_x64-setup.exe", "_arm64-setup.exe",
        "_x64_en-US.msi", "_amd64.deb", "_arm64.deb",
    )]
    for arch in ("x86_64", "aarch64"):
        names.append(f"Keystave-{version}-1.{arch}.rpm")
    for _, target, _ in ROWS:
        ext = "zip" if "windows" in target else "tar.gz"
        names.append(f"keystave-cli-{tag}-{target}.{ext}")

    def notes(files: list[str], body: str = "") -> str:
        assets = [{"name": name, "size": 1048576, "browser_download_url": "untagged-123"} for name in files]
        return render({"tag_name": tag, "assets": assets, "body": body}, "owner/repo", tag)

    manual = "## Changes\nKeep my edits.\n"
    output = notes(names + ["latest.json", "latest-bundled.json", stem + "_x64.app.tar.gz", stem + "_x64.dmg.sig"], manual)
    assert output.endswith(manual) and "·" not in output
    assert "| Platform | Desktop (on demand) | CLI & MCP |" in output
    assert "requires sign-in" in output and "import the ZIP" in output
    assert output.count(MODEL) == 1 and "/bundled-" not in output
    assert len(re.findall(r"\[(?:dmg|exe|msi|deb|rpm|zip|tar\.gz) \(1\.0 MiB\)\]", output.replace("&nbsp;", " "))) == 15
    rows = [line for line in output.splitlines() if line.startswith("| **")]
    assert len(rows) == len(ROWS) and "<br" not in output
    for row, (_, target, formats) in zip(rows, ROWS):
        platform, on_demand, cli = (cell.strip() for cell in row.strip("|").split("|"))
        assert all(" " not in cell for cell in (platform, on_demand, cli))
        assert ("x86_64" if target.startswith("x86_64") else "arm64") in platform.lower()
        assert on_demand.count(LINK_GAP) == len(formats) - 1
    assert notes(names[::-1], output) == output
    assert "Keystave_0.2.0-rc.1.build_x64.dmg" in notes(
        [n.replace("+", ".") if n.endswith(".dmg") else n for n in names]
    )
    urls = re.findall(r"\]\((https://[^)]+)\)", output)
    assert len(urls) == 17 and set(urls) == {
        f"https://github.com/owner/repo/releases/download/{quote(tag)}/{quote(n)}" for n in names
    }
    legacy = ("### Downloads\n\n| Platform | Architecture | Desktop Workbench | CLI & Headless MCP (CLI) |\n"
              + "| row |\n" * 7 + "\n> **Checksums:** SHA256SUMS.txt\n\n")
    assert notes(names, legacy + manual) == output
    assert notes(names, f"{START}\n| On demand | Model included |\n{END}\n\n" + manual) == output
    try:
        notes(names + ["bundled-" + stem + "_x64.dmg"])
    except ValueError:
        pass
    else:
        raise AssertionError("Obsolete desktop bundle allowed")
    for missing in names:
        try:
            notes([n for n in names if n != missing] + [missing + ".sig"])
        except ValueError:
            continue
        raise AssertionError(f"Missing {missing} allowed")
    print("release-downloads: self-test ok", file=sys.stderr)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--release-json", type=Path, help="GitHub release JSON including assets.")
    parser.add_argument("--repo", help="GitHub repository in owner/repo format.")
    parser.add_argument("--tag")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if not (args.release_json and args.repo and args.tag and args.output):
        parser.error("--release-json, --repo, --tag and --output are required")
    try:
        release = json.loads(args.release_json.read_text(encoding="utf-8"))
        args.output.write_text(render(release, args.repo, args.tag), encoding="utf-8")
    except (ValueError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
