#!/usr/bin/env python3
"""Minimal hygiene checks for Markdown docs.

    python3 scripts/check-docs.py

Exit status 1 lists every problem as `file:line: message`. Checks:

- links: every relative Markdown link resolves to a file or folder, and `#anchor` to a heading.
- paths: every backticked repo file or multi-segment directory path (including `{a,b}` braces) exists.
- router: every doc under docs/ is linked from AGENTS.md §2, and every doc §2 links exists.
- budgets: each doc stays under 40,000 bytes and each prose line under 800 characters.

Local drafts under docs/plans/ and build outputs may be absent in a clean checkout.
"""

from __future__ import annotations

import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCAL_DOC_PREFIXES = ("docs/plans/",)
ROOT_DOCS = ("AGENTS.md", "README.md", "SECURITY.md", "DESIGN.md", "tests/datasets/README.md")
MAX_DOC_BYTES = 40_000
MAX_LINE_CHARS = 800

# Backticked names that are not repository files: vault paths and build outputs.
VAULT_PREFIXES = (".keystave/", "cases/", "sources/", "principles/", "modes/", "themes/", "~/")
NON_REPO_FILES = frozenset(
    {
        "config.toml",
        "secrets.enc",
        "secrets.toml",
        "project.json",
        "projects.json",
        "tray-config.json",
        "graph.sqlite",
        "workbench-bundle.js",
        "workbench-bundle.css",
        "canvas-compute-worker.js",
        "models.generated.js",
        "latest.json",
        "latest-bundled.json",
    }
)

PATH_TOKEN = re.compile(r"^[A-Za-z0-9_.\-/]+\.(?:ts|tsx|rs|css|json|ya?ml|toml|py|mjs|js|html|md|svg|png)$")
DIR_TOKEN = re.compile(r"^[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-]+)+/$")
BRACE_PATH_TOKEN = re.compile(
    r"^([A-Za-z0-9_.\-/]+)\{([A-Za-z0-9_.\-]+(?:,[A-Za-z0-9_.\-]+)+)\}([A-Za-z0-9_.\-/]*)$"
)
LINK = re.compile(r"\]\(([^)\s]+)\)")
INLINE_CODE = re.compile(r"`([^`\n]+)`")
FENCE = re.compile(r"^\s*(```|~~~)")


@dataclass(frozen=True)
class Problem:
    path: str
    line: int
    message: str

    def __str__(self) -> str:
        return f"{self.path}:{self.line}: {self.message}"


def tracked_files() -> list[str]:
    out = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    return [line for line in out.splitlines() if line and (ROOT / line).exists()]


def doc_files(files: list[str]) -> list[str]:
    docs = [d for d in ROOT_DOCS if (ROOT / d).is_file()]
    docs += sorted(
        f for f in files if f.startswith("docs/") and not f.startswith(LOCAL_DOC_PREFIXES) and f.endswith(".md")
    )
    return docs


def prose_lines(text: str) -> list[tuple[int, str]]:
    """Lines outside fenced code blocks, numbered from 1."""
    lines: list[tuple[int, str]] = []
    in_fence = False
    for number, line in enumerate(text.splitlines(), start=1):
        if FENCE.match(line):
            in_fence = not in_fence
            continue
        if not in_fence:
            lines.append((number, line))
    return lines


def heading_slugs(path: Path) -> set[str]:
    """GitHub-style anchors of a Markdown file's headings."""
    slugs: set[str] = set()
    for _, line in prose_lines(path.read_text(encoding="utf-8")):
        heading = re.match(r"^#{1,6}\s+(.*?)\s*#*\s*$", line)
        if not heading:
            continue
        text = re.sub(r"[`*\[\]()]", "", heading.group(1)).strip().lower()
        slug = re.sub(r"\s", "-", re.sub(r"[^\w\s-]", "", text))
        candidate, suffix = slug, 1
        while candidate in slugs:
            candidate, suffix = f"{slug}-{suffix}", suffix + 1
        slugs.add(candidate)
    return slugs


def check_links(doc: str, text: str) -> list[Problem]:
    problems = []
    base = (ROOT / doc).parent
    for number, line in prose_lines(text):
        for match in LINK.finditer(line):
            target, _, anchor = match.group(1).partition("#")
            if re.match(r"^[a-z]+:", target):
                continue
            path = (base / target) if target else ROOT / doc
            if not path.exists():
                problems.append(Problem(doc, number, f"broken link: {target}"))
            elif anchor and path.suffix == ".md" and anchor not in heading_slugs(path):
                problems.append(Problem(doc, number, f"no heading for anchor: {target}#{anchor}"))
    return problems


def is_non_repo_path(token: str) -> bool:
    normalized = token[2:] if token.startswith("./") else token
    if normalized.startswith(VAULT_PREFIXES) or "://" in token or "<" in token or "*" in token:
        return True
    if normalized.startswith((*LOCAL_DOC_PREFIXES, "target/", "dist/")) or "/dist/" in token:
        return True
    return Path(token).name in NON_REPO_FILES


def path_exists(token: str, files: list[str], basenames: set[str]) -> bool:
    if "/" not in token:
        return token in basenames
    candidates = (ROOT / token, ROOT / "apps/desktop" / token, ROOT / "apps/desktop/src" / token)
    if any(c.exists() for c in candidates):
        return True
    suffix = "/" + (token[2:] if token.startswith("./") else token)
    return any(f.endswith(suffix) for f in files)


def dir_exists(token: str) -> bool:
    rel = token.rstrip("/")
    candidates = (ROOT / rel, ROOT / "apps/desktop" / rel, ROOT / "apps/desktop/src" / rel)
    return any(c.is_dir() for c in candidates)


def expand_brace_path(token: str) -> list[str]:
    match = BRACE_PATH_TOKEN.match(token)
    if not match:
        return [token]
    prefix, group, suffix = match.groups()
    if "/" not in prefix and "/" not in suffix:
        return [token]
    return [f"{prefix}{item}{suffix}" for item in group.split(",") if item]


def check_code_paths(doc: str, text: str, files: list[str], basenames: set[str]) -> list[Problem]:
    problems = []
    for number, line in prose_lines(text):
        for match in INLINE_CODE.finditer(line):
            raw = match.group(1).strip()
            if is_non_repo_path(raw):
                continue
            for token in expand_brace_path(raw):
                if is_non_repo_path(token):
                    continue
                if DIR_TOKEN.match(token):
                    if not dir_exists(token):
                        problems.append(Problem(doc, number, f"no such directory: {token}"))
                    continue
                if PATH_TOKEN.match(token) and not path_exists(token, files, basenames):
                    problems.append(Problem(doc, number, f"no such file: {token}"))
    return problems


def router_links() -> tuple[set[str], list[Problem]]:
    text = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    section = re.search(r"^## 2\..*?(?=^## 3\.)", text, flags=re.S | re.M)
    if not section:
        return set(), [Problem("AGENTS.md", 1, "no '## 2.' router section")]
    start_line = text[: section.start()].count("\n") + 1
    linked: set[str] = set()
    problems = []
    for offset, line in enumerate(section.group(0).splitlines()):
        for match in LINK.finditer(line):
            target = match.group(1).split("#", 1)[0]
            if not target.endswith(".md"):
                continue
            resolved = (ROOT / target).resolve()
            if not resolved.is_file():
                problems.append(Problem("AGENTS.md", start_line + offset, f"router links a missing doc: {target}"))
            else:
                linked.add(resolved.relative_to(ROOT).as_posix())
    return linked, problems


def check_router(docs: list[str]) -> list[Problem]:
    linked, problems = router_links()
    for doc in docs:
        if doc.startswith("docs/") and not doc.startswith(LOCAL_DOC_PREFIXES) and doc not in linked:
            problems.append(Problem(doc, 1, "not linked from the AGENTS.md §2 router"))
    return problems


def check_budget(doc: str, text: str) -> list[Problem]:
    problems = []
    size = len(text.encode("utf-8"))
    if size > MAX_DOC_BYTES:
        problems.append(Problem(doc, 1, f"{size} bytes, over the {MAX_DOC_BYTES} byte budget"))
    for number, line in prose_lines(text):
        if len(line) > MAX_LINE_CHARS:
            problems.append(Problem(doc, number, f"line of {len(line)} characters, over {MAX_LINE_CHARS}"))
    return problems


def main() -> int:
    files = tracked_files()
    basenames = {Path(f).name for f in files}
    docs = doc_files(files)
    problems: list[Problem] = []
    for doc in docs:
        text = (ROOT / doc).read_text(encoding="utf-8")
        problems += check_links(doc, text)
        problems += check_code_paths(doc, text, files, basenames)
        problems += check_budget(doc, text)
    problems += check_router(docs)

    print(f"check-docs: {len(docs)} docs, {len(problems)} problem(s)", file=sys.stderr)
    for problem in sorted(problems, key=lambda p: (p.path, p.line, p.message)):
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
