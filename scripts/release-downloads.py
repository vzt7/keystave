#!/usr/bin/env python3
"""Format release notes and build download links from the uploaded GitHub assets."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote

ROWS = (
    ("macOS Apple Silicon", "aarch64-apple-darwin", ("DMG",)),
    ("macOS Intel", "x86_64-apple-darwin", ("DMG",)),
    ("Windows x64", "x86_64-pc-windows-msvc", ("EXE", "MSI")),
    ("Windows ARM64", "aarch64-pc-windows-msvc", ("EXE",)),
    ("Linux x64", "x86_64-unknown-linux-gnu", ("DEB", "RPM")),
    ("Linux ARM64", "aarch64-unknown-linux-gnu", ("DEB", "RPM")),
)
NOTES = Path(__file__).with_name("release-notes.json")
CHANGES = "### What’s new"
HEADER = "| Platform | Desktop | CLI & MCP |"
LINK_GAP = "&nbsp;" * 3
START = "<!-- keystave-downloads:start -->"
END = "<!-- keystave-downloads:end -->"
# A pasted preview can lack the markers. Recognize both checksum styles and
# the optional migration paragraph without consuming other hand-written text.
PREVIEW = re.compile(
    rf"^### Downloads\n\n{re.escape(HEADER)}\n(?:\| .*\|\n){{{len(ROWS) + 1}}}\n"
    r"(?:.*\[E5 ZIP(?: \(.*? MiB\))?\].*\n\n)?"
    r"(?:Verify downloads with the )?\[SHA-256 checksums\]\(https://[^\n)]+/SHA256SUMS\.txt\)\.?$",
    re.MULTILINE,
)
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
    if any(name.startswith("bundled-Keystave_") for name in assets):
        raise ValueError("Draft still contains obsolete desktop bundles")

    def link(pattern: str, label: str, *, show_size: bool = False) -> str:
        matches = [n for n in assets if re.fullmatch(pattern, n, re.IGNORECASE)]
        if len(matches) != 1:
            raise ValueError(f"Expected one uploaded asset matching {pattern}, found {matches}")
        name = matches[0]
        if show_size:
            label += f"&nbsp;({assets[name] / 2**20:.1f}&nbsp;MiB)"
        return f"[{label}]({base}{quote(name, safe='')})"

    lines = ["### Downloads", "", HEADER, "| --- | --- | --- |"]
    # The Tauri action normalizes '+' in build metadata to a dot in asset names.
    version = re.escape(tag[1:]).replace(r"\+", "[+.]")
    for platform, target, formats in ROWS:
        arch = r"(?:aarch64|arm64)" if target.startswith("aarch64") else r"(?:x64|x86_64|amd64)"
        cells = [platform]
        links = []
        for fmt in formats:
            # Tauri's native RPM uses Keystave-version-release.arch.rpm.
            # The action also emits Keystave_version_arch.rpm for renamed assets.
            suffix = {
                "RPM": rf"(?:-\d+\.|_){arch}",
                "EXE": rf"_{arch}-setup",
                "MSI": rf"_{arch}(?:_[a-z]+-[a-z]+)?",
            }.get(fmt, rf"_{arch}")
            links.append(link(rf"Keystave[_-]{version}{suffix}\.{fmt}", fmt.lower(), show_size=True))
        cells.append(LINK_GAP.join(links))
        ext = "zip" if "windows" in target else "tar.gz"
        cells.append(link(re.escape(f"keystave-cli-{tag}-{target}.{ext}"), ext, show_size=True))
        lines.append("| " + " | ".join(cells) + " |")
    notes = json.loads(NOTES.read_text(encoding="utf-8")).get(tag, {})
    highlights = notes.get("highlights", [])
    if not isinstance(highlights, list) or not all(isinstance(s, str) and s.strip() for s in highlights):
        raise ValueError(f"Expected a list of non-empty highlights for {tag}")
    # Historical migration notes pin the model supported by that app version.
    if "model_note" in notes:
        model_note = notes["model_note"]
        if not isinstance(model_note, str) or model_note.count("{model}") != 1:
            raise ValueError("Expected exactly one {model} link in model_note")
        model_tag = notes["model_tag"]
        if not re.fullmatch(r"e5-[a-z0-9-]+-v[0-9]+", model_tag):
            raise ValueError(f"Invalid E5 release tag: {model_tag}")
        model = f"[E5 ZIP](https://github.com/{repo}/releases/download/{model_tag}/keystave-{model_tag}.zip)"
        lines.extend(["", model_note.replace("{model}", model)])
    checksums = link(r"SHA256SUMS\.txt", "SHA-256 checksums")
    lines.extend(["", f"Verify downloads with the {checksums}."])
    return compose(release.get("body") or "", "\n".join(lines), highlights, repo, tag)


def compose(body: str, downloads: str, highlights: list[str], repo: str, tag: str) -> str:
    section = f"{START}\n{downloads}\n{END}"
    base = f"https://github.com/{repo}"
    history = rf"{re.escape(base)}/(?:compare|commits)/[^\s)]+"

    def refresh(before: str, after: str) -> str:
        # The previous template put its footer just outside the managed block.
        # GitHub shortens a bare comparison URL to the version range.
        after = re.sub(
            rf"\A((?:\r?\n)+)\[Full changelog\]\(({history})\)(?=\r?\n|\Z)",
            r"\1**Full Changelog**: \2", after,
        )
        return before + section + after

    if START in body or END in body:
        if body.count(START) != 1 or body.count(END) != 1 or body.index(START) > body.index(END):
            raise ValueError("Malformed Downloads markers in release body")
        before, _, rest = body.partition(START)
        previous, _, after = rest.partition(END)
        if HEADER in previous:
            return refresh(before, after)
        body = before + after
    body = body.replace("\r\n", "\n")
    preview = PREVIEW.search(body)
    if preview:
        return refresh(body[:preview.start()], body[preview.end():])
    body = LEGACY.sub("", body, count=1).strip()

    # GitHub's generated notes may contain only a comparison link (direct pushes).
    compare = re.search(rf"^\*\*Full Changelog\*\*:\s*({history})$", body, re.M)
    if compare:
        body = (body[:compare.start()] + body[compare.end():]).strip()
    url = compare[1] if compare else f"{base}/commits/{quote(tag, safe='')}"
    heading, _, changes = body.partition("\n")
    if not body or heading in ("## What's Changed", "## What’s Changed"):
        # Prefer curated highlights to GitHub's generated PR bullets. Retain
        # free text, contributor credits and other sections written in the draft.
        if highlights:
            changes = re.sub(rf"^\* .+ in {re.escape(base)}/pull/\d+ *$", "", changes, flags=re.M)
            summary = "\n".join(f"- {item}" for item in highlights)
            changes = summary + "\n\n" + changes.strip()
        body = changes.strip()
        if body and not body.startswith("## "):
            body = f"{CHANGES}\n\n{body}"
    return "\n\n".join(part for part in (body, section, f"**Full Changelog**: {url}") if part) + "\n"


def self_test() -> None:
    tag = "v0.2.0-rc.1+build"
    version = tag[1:]
    names = ["SHA256SUMS.txt"]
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

    def notes(files: list[str], body: str = "", release_tag: str = tag) -> str:
        assets = [{"name": name, "size": 1048576, "browser_download_url": "untagged-123"} for name in files]
        return render({"tag_name": release_tag, "assets": assets, "body": body}, "owner/repo", release_tag)

    manual = "## Changes\nKeep my edits.\n"
    output = notes(names + ["latest.json", "latest-bundled.json", stem + "_x64.app.tar.gz", stem + "_x64.dmg.sig"], manual)
    assert output.startswith(manual) and "·" not in output
    assert "| Platform | Desktop | CLI & MCP |" in output and "sign-in" not in output
    assert "before upgrading" not in output and "is now a separate download" not in output
    assert "keystave-e5-" not in output and "E5 ZIP" not in output and "/bundled-" not in output
    assert output.count("MiB") == 15
    checksums = f"[SHA-256 checksums](https://github.com/owner/repo/releases/download/{quote(tag)}/SHA256SUMS.txt)"
    assert f"\n\nVerify downloads with the {checksums}.\n{END}" in output
    rows = [line for line in output.splitlines() if line.startswith(("| macOS", "| Linux", "| Windows"))]
    assert len(rows) == len(ROWS) and "<br" not in output
    for row, (name, target, formats) in zip(rows, ROWS):
        platform, on_demand, cli = (cell.strip() for cell in row.strip("|").split("|"))
        assert platform == name and "(" not in platform
        size = "&nbsp;(1.0&nbsp;MiB)"
        assert re.findall(r"\[([^]]+)\]", on_demand) == [fmt.lower() + size for fmt in formats]
        ext = "zip" if "windows" in target else "tar.gz"
        assert cli.startswith(f"[{ext}{size}](")
        assert on_demand.count(LINK_GAP) == len(formats) - 1
    assert notes(names[::-1], output) == output
    edited = "Before\n" + output + "After\n"
    assert notes(names, edited) == edited
    assert "Keystave_0.2.0-rc.1.build_x64.dmg" in notes(
        [n.replace("+", ".") if n.endswith(".dmg") else n for n in names]
    )
    urls = re.findall(r"\]\((https://[^)]+/releases/download/[^)]+)\)", output)
    assert len(urls) == 16 and set(urls) == {
        f"https://github.com/owner/repo/releases/download/{quote(tag)}/{quote(n)}" for n in names
    }
    compare = f"https://github.com/owner/repo/compare/v0.1.4...{tag}"
    footer = f"**Full Changelog**: {compare}\r\n"
    generated = notes(names, "## What's Changed\r\n\r\n* Improve search\r\n\r\n" + footer)
    assert generated.startswith("### What’s new\n\n* Improve search\n\n")
    assert generated.endswith(f"{END}\n\n**Full Changelog**: {compare}\n")
    assert generated.count(compare) == 1 and notes(names, generated) == generated
    assert CHANGES not in notes(names, footer) and CHANGES not in notes(names)
    assert CHANGES not in notes(names, "## What's Changed\n\n" + footer)
    commits = f"https://github.com/owner/repo/commits/{quote(tag)}"
    assert notes(names).endswith(f"**Full Changelog**: {commits}\n")

    # Refresh both marked drafts and pasted previews from the previous template.
    def unmarked(text: str) -> str:
        return text.replace(START + "\n", "").replace(END + "\n", "")

    previous = generated.replace(f"**Full Changelog**: {compare}", f"[Full changelog]({compare})")
    previous = previous.replace(
        f"Verify downloads with the {checksums}.",
        f"[E5 ZIP (53.2 MiB)](https://example.com/keystave-e5-small-w4a8-win-v1.zip)\n\n{checksums}",
    )
    assert notes(names, previous.replace(compare, commits)) == generated.replace(compare, commits)
    for draft in (previous, unmarked(previous), unmarked(generated)):
        assert notes(names, draft) == generated
        assert notes(names, "Before\n" + draft + "After\n") == "Before\n" + generated + "After\n"
    custom = generated.replace(f"**Full Changelog**: {compare}", "[Full changelog](https://example.com/log)")
    assert notes(names, custom) == custom

    # Round each uploaded file's actual byte size independently, including CLI archives.
    files = [n.replace(version, "0.1.5") for n in names]
    examples = {
        "Keystave_0.1.5_x64-setup.exe": (14885778, "exe (14.2 MiB)"),
        "Keystave_0.1.5_x64_en-US.msi": (20201472, "msi (19.3 MiB)"),
        "keystave-cli-v0.1.5-x86_64-pc-windows-msvc.zip": (10686833, "zip (10.2 MiB)"),
    }
    assets = [{"name": n, "size": examples[n][0] if n in examples else 1048576} for n in files]
    sized = render({"tag_name": "v0.1.5", "assets": assets}, "owner/repo", "v0.1.5")
    assert "E5 ZIP" not in sized and "keystave-e5-" not in sized and "·" not in sized
    for name, (_, label) in examples.items():
        assert f"[{label}](https://github.com/owner/repo/releases/download/v0.1.5/{name})" in sized.replace("&nbsp;", " ")
    assert notes(files, unmarked(sized).replace("\n", "\r\n"), "v0.1.5") == notes(files, "", "v0.1.5")

    # Only the version that introduced the standalone model needs migration copy.
    current = [n.replace(version, "0.1.4") for n in names]
    old = f"{START}\nOld downloads\n{END}\n\n**Full Changelog**: https://github.com/owner/repo/compare/v0.1.3...v0.1.4"
    approved = notes(current, old, "v0.1.4")
    assert approved.startswith("### What’s new\n\n- **Chat and MCP**") and approved.count("\n- **") == 3
    assert "before upgrading offline" in approved and "·" not in approved
    assert "releases/download/e5-small-w4a8-win-v1/keystave-e5-small-w4a8-win-v1.zip" in approved
    assert approved.index(HEADER) < approved.index("[E5 ZIP") < approved.index("[SHA-256")
    assert approved.index("[SHA-256") < approved.index("**Full Changelog**")
    preview = unmarked(approved)
    assert notes(current, preview, "v0.1.4") == approved
    stale = preview.replace("1.0 MiB", "2.0 MiB").replace("\n", "\r\n")
    assert notes(current, stale, "v0.1.4") == approved
    github = "## What's Changed\n* PR title by @author in https://github.com/owner/repo/pull/7\n\n"
    curated = notes(current, github + manual, "v0.1.4")
    assert "PR title" not in curated and "Chat and MCP" in curated and manual in curated
    assert "PR title" in notes(names, github)
    legacy = ("### Downloads\n\n| Platform | Architecture | Desktop Workbench | CLI & Headless MCP (CLI) |\n"
              + "| row |\n" * 7 + "\n> **Checksums:** SHA256SUMS.txt\n\n")
    assert notes(names, legacy + manual) == output
    assert notes(names, f"{START}\n| On demand | Model included |\n{END}\n\n" + manual) == output
    for bad in (START, END, END + START, START + START + END):
        try:
            notes(names, bad)
        except ValueError:
            continue
        raise AssertionError("Malformed download markers allowed")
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
