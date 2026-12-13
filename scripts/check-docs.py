#!/usr/bin/env python3
"""Checks that the Markdown docs still match the repository.

    python3 scripts/check-docs.py

Exit status 1 lists every problem as `file:line: message`. Checks:

- links: every relative Markdown link resolves to a file or folder, and a `#anchor` to a heading.
- paths: every file path written in backticks exists (vault paths and build outputs excepted).
- router: every doc under docs/ is linked from AGENTS.md §2, and every doc that §2 links exists.
- registries: lists the code defines (MCP tools, Tauri commands, dispatch_ipc commands, built-in
  modes, built-in canvas themes) match the doc that owns them, and only that doc lists them in full.
- identifiers: every camelCase / snake_case / PascalCase / SCREAMING_CASE name, `#dom-id` and
  `data-*` attribute written in backticks appears in the code (apps/, crates/, scripts/, tests/). A line
  marked "(planned)" may name code that does not exist yet; EXTERNAL_NAMES lists names from
  third-party APIs and protocols.
- budgets: a doc stays under 40,000 bytes and its prose lines under 800 characters.

Local drafts under docs/plans/ are gitignored and skipped.
"""

from __future__ import annotations

import re
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UNROUTED_PREFIXES = ("docs/plans/",)
ROOT_DOCS = ("AGENTS.md", "README.md", "DESIGN.md", "tests/datasets/README.md")

# Backticked names that are not repository files: vault files, build outputs, and files in
# third-party packages.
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
    }
)
PATH_TOKEN = re.compile(r"^[A-Za-z0-9_.\-/]+\.(?:ts|tsx|rs|css|json|ya?ml|toml|py|mjs|js|html|md|svg|png)$")
BRACE_PATH_TOKEN = re.compile(r"^([A-Za-z0-9_.\-/]+)\{([A-Za-z0-9_.\-]+(?:,[A-Za-z0-9_.\-]+)+)\}([A-Za-z0-9_.\-/]*)$")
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
        f for f in files if f.startswith("docs/") and not f.startswith("docs/plans/") and f.endswith(".md")
    )
    return docs


def is_unrouted(doc: str) -> bool:
    return doc.startswith(UNROUTED_PREFIXES)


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
    if token.startswith(VAULT_PREFIXES) or "<" in token or "*" in token:
        return True
    if token.startswith("dist/") or "/dist/" in token:
        return True
    return Path(token).name in NON_REPO_FILES


def path_exists(token: str, files: list[str], basenames: set[str]) -> bool:
    if "/" not in token:
        return token in basenames
    candidates = (ROOT / token, ROOT / "apps/desktop" / token, ROOT / "apps/desktop/src" / token)
    if any(c.exists() for c in candidates):
        return True
    suffix = "/" + token.lstrip("./")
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
            expanded = expand_brace_path(raw)
            is_brace = len(expanded) > 1
            for token in expanded:
                if is_non_repo_path(token):
                    continue
                if is_brace and token.endswith("/"):
                    if not dir_exists(token):
                        problems.append(Problem(doc, number, f"no such directory: {token} (from {raw})"))
                    continue
                if not PATH_TOKEN.match(token):
                    continue
                if not path_exists(token, files, basenames):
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
        if doc.startswith("docs/") and not is_unrouted(doc) and doc not in linked:
            problems.append(Problem(doc, 1, "not linked from the AGENTS.md §2 router"))
    return problems


# ── Registries: lists the code defines, and the doc that owns each list ──────────────────────


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def mcp_tool_names() -> list[str]:
    return re.findall(r'"name":\s*"(keystave_[a-z_]+)"', read("crates/keystave-core/src/mcp.rs"))


def tauri_command_names() -> list[str]:
    source = read("apps/desktop/src-tauri/build.rs")
    listed = re.search(r"\.commands\(&\[(.*?)\]\)", source, flags=re.S)
    return re.findall(r'"([a-z_]+)"', listed.group(1)) if listed else []


def dispatch_ipc_command_names() -> list[str]:
    source = read("apps/desktop/src-tauri/src/lib.rs")
    start = source.index("match command {", source.index("fn dispatch_ipc_command_with_revisions"))
    arms = re.findall(r'^ {12}((?:"[a-z_0-9]+"\s*\|?\s*)+)=>', source[start:], flags=re.M)
    return [name for arm in arms for name in re.findall(r'"([a-z_0-9]+)"', arm)]


def builtin_mode_ids() -> list[str]:
    listed = re.search(r"BUILTIN_MODE_IDS: \[&str; \d+\] = \[(.*?)\];", read("crates/keystave-core/src/mode.rs"), flags=re.S)
    return re.findall(r'"([a-z_]+)"', listed.group(1)) if listed else []


def builtin_theme_ids() -> list[str]:
    listed = re.search(r"BUILTIN_THEME_FILES: .*?= \[(.*?)\n\];", read("crates/keystave-core/src/canvas_theme.rs"), flags=re.S)
    return re.findall(r'\(\s*"([a-z_]+)",', listed.group(1)) if listed else []


@dataclass(frozen=True)
class Registry:
    what: str
    owner: str
    code_ids: Callable[[], list[str]]
    # Heading prefix of the owner section whose table lists exactly the code's ids (first column);
    # None: the owner only has to name every id somewhere.
    table_section: str | None = None


REGISTRIES = (
    Registry("Tauri commands", "docs/standards/ipc-and-mcp-contracts.md", tauri_command_names, "## 1."),
    Registry("dispatch_ipc commands", "docs/standards/ipc-and-mcp-contracts.md", dispatch_ipc_command_names, "## 2."),
    Registry("MCP tools", "docs/standards/ipc-and-mcp-contracts.md", mcp_tool_names, "## 4."),
    Registry("built-in modes", "docs/standards/schemas-and-modes.md", builtin_mode_ids),
    Registry("built-in canvas themes", "docs/standards/schemas-and-modes.md", builtin_theme_ids),
)


def section_text(text: str, heading_prefix: str) -> tuple[str, int] | None:
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if line.startswith(heading_prefix)), None)
    if start is None:
        return None
    level = len(heading_prefix) - len(heading_prefix.lstrip("#"))
    end = next(
        (i for i in range(start + 1, len(lines)) if re.match(rf"^#{{1,{level}}} ", lines[i])),
        len(lines),
    )
    return "\n".join(lines[start:end]), start + 1


def check_registry(registry: Registry) -> list[Problem]:
    code = set(registry.code_ids())
    if not code:
        return [Problem("scripts/check-docs.py", 1, f"could not read the {registry.what} from the code")]
    text = read(registry.owner)
    if registry.table_section is None:
        named = set(re.findall(r"`([a-z_]+)`", text))
        return [Problem(registry.owner, 1, f"{registry.what}: `{name}` is not described") for name in sorted(code - named)]
    found = section_text(text, registry.table_section)
    if found is None:
        return [Problem(registry.owner, 1, f"no section '{registry.table_section}' listing the {registry.what}")]
    section, line = found
    documented = set(re.findall(r"^\| `([a-z_0-9]+)`", section, flags=re.M))
    problems = [Problem(registry.owner, line, f"{registry.what}: `{name}` is missing from the table") for name in sorted(code - documented)]
    problems += [Problem(registry.owner, line, f"{registry.what}: `{name}` is not in the code") for name in sorted(documented - code)]
    return problems


# ── Identifiers, size budgets, duplicated lists ─────────────────────────────────

SOURCE_SUFFIXES = (".ts", ".tsx", ".rs", ".css", ".html", ".py", ".mjs", ".json", ".yml", ".yaml", ".toml")
MAX_DOC_BYTES = 40_000
MAX_LINE_CHARS = 800
# Names from third-party APIs, protocols and the Web platform that docs may cite.
EXTERNAL_NAMES = frozenset(
    {
        "asChild",
        "allowPropagation",
        "defaultPrevented",
        "eventDetails",
        "preventDefault",
        "stopPropagation",
        "setState",
        "useDismiss",
        "useDialogRoot",
        "simplifySelection",
        "useSyncExternalStore",
        "requestAnimationFrame",
        "getBoundingClientRect",
        "scrollLeft",
        "devicePixelRatio",
        "premultipliedAlpha",
        "inputRequests",
        "inputResponses",
        "requestState",
        "resultType",
        "supportedVersions",
        "clientCapabilities",
        "protocolVersion",
        "serverInfo",
        "readOnlyHint",
        "destructiveHint",
        "openWorldHint",
        "max_tokens",
        "max_completion_tokens",
        "webkitdirectory",
        "release_date",
        "tool_call",
        "mcpServers",
    }
)
IDENT_PATTERNS = (
    re.compile(r"(?<![\w#.-])([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*)\b"),  # camelCase
    re.compile(r"(?<![\w#.-])([A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*)\b"),  # PascalCase
    re.compile(r"(?<![\w#.-])([a-z][a-z0-9]*_[a-z0-9_]+)\b"),  # snake_case
    re.compile(r"(?<![\w#.-])([A-Z][A-Z0-9]*_[A-Z0-9_]+)\b"),  # SCREAMING_CASE
    re.compile(r"(?<![\w&])#([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b"),  # DOM id with a hyphen
    re.compile(r"(?<![\w-])(data-[a-z][a-z0-9-]*[a-z0-9])"),  # data attribute
)
PLANNED = "(planned)"
NODE_ID = re.compile(r"^[a-z]+(?:-[a-z0-9]+)*-\d+$")  # sample node ids such as f-101, prin-001


def source_corpus(files: list[str]) -> str:
    parts = []
    for f in files:
        if f.startswith(("apps/", "crates/", "scripts/", "tests/")) and f.endswith(SOURCE_SUFFIXES):
            parts.append((ROOT / f).read_text(encoding="utf-8", errors="ignore"))
    return "\n".join(parts)


def in_code(name: str, corpus: str) -> bool:
    if name in corpus:
        return True
    if name.startswith("data-"):  # also set through element.dataset.camelCase
        head, *rest = name[len("data-") :].split("-")
        return f"dataset.{head}{''.join(part.title() for part in rest)}" in corpus
    return False


def check_identifiers(doc: str, text: str, corpus: str) -> list[Problem]:
    problems = []
    seen: set[str] = set()
    for number, line in prose_lines(text):
        if PLANNED in line:  # a planned rule may name code that does not exist yet
            continue
        for match in INLINE_CODE.finditer(line):
            token = match.group(1)
            if PATH_TOKEN.match(token.strip()):
                continue
            for pattern in IDENT_PATTERNS:
                for name in pattern.findall(token):
                    if len(name) < 6 or name in EXTERNAL_NAMES or name in seen or NODE_ID.match(name):
                        continue
                    seen.add(name)
                    if not in_code(name, corpus):
                        problems.append(Problem(doc, number, f"`{name}` does not appear in the code"))
    return problems


def check_budget(doc: str, text: str) -> list[Problem]:
    problems = []
    size = len(text.encode("utf-8"))
    if size > MAX_DOC_BYTES:
        problems.append(Problem(doc, 1, f"{size} bytes, over the {MAX_DOC_BYTES} byte budget: split by owned paths or cut"))
    for number, line in prose_lines(text):
        if len(line) > MAX_LINE_CHARS:
            problems.append(Problem(doc, number, f"line of {len(line)} characters, over {MAX_LINE_CHARS}"))
    return problems


def check_exclusive_lists(docs: list[str]) -> list[Problem]:
    """A full list of the built-in modes or themes lives only in its owner doc."""
    problems = []
    for registry in REGISTRIES:
        if registry.table_section is not None:
            continue
        ids = set(registry.code_ids())
        for doc in docs:
            if doc == registry.owner or is_unrouted(doc) or doc == "README.md":
                continue
            named = set(re.findall(r"`([a-z_]+)`", read(doc)))
            if ids and ids <= named:
                problems.append(Problem(doc, 1, f"lists every {registry.what}; link {registry.owner} instead"))
    return problems


def main() -> int:
    files = tracked_files()
    basenames = {Path(f).name for f in files}
    docs = doc_files(files)
    corpus = source_corpus(files)
    problems: list[Problem] = []
    for doc in docs:
        text = (ROOT / doc).read_text(encoding="utf-8")
        problems += check_links(doc, text)
        if not is_unrouted(doc):
            problems += check_code_paths(doc, text, files, basenames)
            if doc != "README.md":
                problems += check_identifiers(doc, text, corpus)
                problems += check_budget(doc, text)
    problems += check_router(docs)
    problems += check_exclusive_lists(docs)
    for registry in REGISTRIES:
        problems += check_registry(registry)

    for problem in problems:
        print(problem)
    print(f"check-docs: {len(docs)} docs, {len(problems)} problem(s)", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
