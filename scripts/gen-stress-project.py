#!/usr/bin/env python3
"""Generate deterministic large-scale stress projects as standalone Keystave directories.

The generated projects (standard, dense or custom sizes)
are written into `<vault>/<project_id>/` using the colocated `.keystave/` layout and the canonical
Markdown AST of `keystave-core`. Nothing generated here is committed to git.

Usage:
    python3 scripts/gen-stress-project.py --vault ./demo-projects --preset stress-3k-dense --no-register
    python3 scripts/gen-stress-project.py --vault ./demo-projects --preset stress-30k --no-register --unfolded
    python3 scripts/gen-stress-project.py --self-check
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent

PRESETS: dict[str, dict[str, int | str]] = {
    "stress-1k": {
        "project_id": "proj-stress-1k",
        "name": "压测图谱 1K（1,000 节点 / 2,000 边 / 15 案卷）",
        "nodes": 1000,
        "edges": 2000,
        "cases": 15,
    },
    "stress-3k": {
        "project_id": "proj-stress-3k",
        "name": "压测图谱 3K（3,000 节点 / 6,000 边 / 40 案卷）",
        "nodes": 3000,
        "edges": 6000,
        "cases": 40,
    },
    "stress-10k": {
        "project_id": "proj-stress-10k",
        "name": "压测图谱 10K（10,000 节点 / 20,000 边 / 120 案卷）",
        "nodes": 10000,
        "edges": 20000,
        "cases": 120,
    },
    "stress-3k-dense": {
        "project_id": "proj-stress-3k-dense",
        "name": "密集依赖 3K（3,000 节点 / 24,000 边 / 40 案卷）",
        "nodes": 3000,
        "edges": 24000,
        "cases": 40,
    },
    "stress-30k": {
        "project_id": "proj-stress-30k",
        "name": "跨厂协作 30K（30,000 节点 / 60,000 边 / 360 案卷）",
        "nodes": 30000,
        "edges": 60000,
        "cases": 360,
    },
}

TRACKS = ("Line-A", "Line-B", "Line-C", "Warehouse", "Supply", "Platform")
ENTITIES = (
    "质检-甲组",
    "质检-乙组",
    "机械师老吴",
    "工艺-陈工",
    "仓储-苏晴",
    "财务-李敏",
    "A线机台",
    "B线机台",
    "中心仓",
    "供应链-周航",
    "架构-林悦",
    "SRE-赵峰",
)
PRINCIPLES = (
    ("prin-901", "异常批次先圈定范围再返工", ["quality", "containment"], "批量异常先按机台与时间窗圈定影响范围，再决定返工与放行，避免全仓停摆。"),
    ("prin-902", "工艺窗口点检频率与漂移速率挂钩", ["process", "spc"], "温区等关键工艺参数的点检频率应按漂移速率动态调整，而不是固定班次。"),
    ("prin-903", "账实差异必须当日闭环", ["inventory", "audit"], "盘点差异当日核对单据并闭环，隔日追溯成本呈指数上升。"),
)
SOURCE_FILES = (
    ("2026-02-01-telemetry-batch-log.md", "机台温区与批次遥测原始记录"),
    ("2026-05-15-supplier-lot-audit.md", "来料批次抽检与供应商复盘纪要"),
    ("2026-08-20-warehouse-reconciliation.md", "中心仓盘点差异与单据核销流水"),
)


@dataclass
class GenNode:
    node_id: str
    case_idx: int
    local_idx: int
    node_type: str
    event_time: str
    entities: list[str]
    is_folded: bool = False
    recorded_at: str | None = None
    invalidated_at: str | None = None
    status: str = "active"  # active | falsified | stale
    content: str = ""
    causes: list[str] = field(default_factory=list)
    supports: list[str] = field(default_factory=list)
    depends_on: list[str] = field(default_factory=list)
    links: list[str] = field(default_factory=list)
    falsifies: list[str] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)

    def to_markdown_lines(self) -> list[str]:
        parts = [f"- [{self.node_type}] #{self.node_id}", f"@{self.event_time}"]
        for ent in self.entities:
            parts.append(f"@{ent}")

        modifiers: list[str] = []
        if self.is_folded:
            modifiers.append("folded")
        if self.recorded_at and self.recorded_at != self.event_time:
            modifiers.append(f"recorded @{self.recorded_at}")
        if self.status == "falsified":
            if self.invalidated_at:
                modifiers.append(f"falsified @{self.invalidated_at}")
            else:
                modifiers.append("falsified")
        elif self.status == "stale":
            modifiers.append("stale")

        if modifiers:
            parts.append(f"({', '.join(modifiers)})")
        parts.append(self.content)

        lines = [" ".join(parts)]
        if self.causes:
            refs = ", ".join(f"#{tid}" for tid in self.causes)
            lines.append(f"  - <- causes: {refs}")
        if self.supports:
            refs = ", ".join(f"#{tid}" for tid in self.supports)
            lines.append(f"  - <- supports: {refs}")
        if self.depends_on:
            refs = ", ".join(f"#{tid}" for tid in self.depends_on)
            lines.append(f"  - <- depends_on: {refs}")
        if self.links:
            refs = ", ".join(f"#{tid}" for tid in self.links)
            lines.append(f"  - -> links: {refs}")
        if self.falsifies:
            refs = ", ".join(f"#{tid}" for tid in self.falsifies)
            lines.append(f"  - ! falsifies: {refs}")
        for src in self.sources:
            lines.append(f"  - @source: {src}")
        return lines


def die(msg: str) -> None:
    print(f"error: {msg}", file=sys.stderr)
    raise SystemExit(1)


def date_in_2026(day_offset: int) -> str:
    base = dt.date(2026, 1, 1)
    clamped = max(0, min(364, day_offset))
    return (base + dt.timedelta(days=clamped)).isoformat()


def generate_graph(
    num_nodes: int,
    num_edges: int,
    num_cases: int,
    seed: int,
    unfolded: bool = False,
) -> tuple[list[list[GenNode]], dict[str, int]]:
    if num_cases < 1:
        die("cases must be >= 1")
    if num_nodes < num_cases * 4:
        die(f"nodes ({num_nodes}) must be at least 4x cases ({num_cases})")
    if num_edges < num_nodes:
        die(f"edges ({num_edges}) must be >= nodes ({num_nodes})")

    rng = random.Random(seed)

    # Distribute nodes across cases deterministically
    base_per_case = num_nodes // num_cases
    remainder = num_nodes % num_cases
    case_sizes = [base_per_case + (1 if c < remainder else 0) for c in range(num_cases)]

    # Target ~2% falsified nodes, each with a 1..3-hop isolated downstream stale chain
    target_falsified = max(1, round(num_nodes * 0.02))
    cases_nodes: list[list[GenNode]] = []
    all_nodes_by_id: dict[str, GenNode] = {}

    # Plan falsified branches per case so they never spill into the main spine
    falsified_per_case = [0] * num_cases
    for i in range(target_falsified):
        falsified_per_case[i % num_cases] += 1

    edge_set: set[tuple[str, str, str]] = set()  # (source_id, target_id, relation)

    def add_edge(src_id: str, dst_id: str, relation: str, owner: GenNode) -> bool:
        if src_id == dst_id:
            return False
        key = (src_id, dst_id, relation)
        if key in edge_set:
            return False
        edge_set.add(key)
        if relation == "CAUSES":
            owner.causes.append(src_id)
        elif relation == "SUPPORTS":
            owner.supports.append(src_id)
        elif relation == "DEPENDS_ON":
            owner.depends_on.append(dst_id)
        elif relation == "LINKS":
            owner.links.append(dst_id)
        elif relation == "FALSIFIES":
            owner.falsifies.append(dst_id)
        return True

    node_types_cycle = ("fact", "note", "decision", "outcome", "idea")

    # Track active spine nodes per case so skip/cross-case edges only attach to active spine nodes
    # (keeping the 1..3-hop stale cascades bounded and exact).
    active_spine_by_case: list[list[GenNode]] = [[] for _ in range(num_cases)]
    falsified_roots: list[GenNode] = []
    expected_stale_ids: set[str] = set()

    global_idx = 0
    for c_idx in range(num_cases):
        size = case_sizes[c_idx]
        c_nodes: list[GenNode] = []

        # Reserve slots at the tail of the case for falsified side-branches (1 root + 1..3 stale hops each)
        num_f_branches = falsified_per_case[c_idx]
        branch_specs: list[int] = []
        reserved_slots = 0
        for b in range(num_f_branches):
            hops = 1 + ((c_idx + b + seed) % 3)  # 1, 2, or 3 downstream hops
            if size - reserved_slots - (1 + hops) >= 3:
                branch_specs.append(hops)
                reserved_slots += 1 + hops

        spine_count = size - reserved_slots

        # Create spine nodes
        for l_idx in range(spine_count):
            nid = f"s-{c_idx:03d}-{l_idx + 1:04d}"
            ntype = node_types_cycle[(global_idx + l_idx) % len(node_types_cycle)]
            is_folded = ntype == "idea" and not unfolded
            # Monotone within each spine. Leave room for late records and side branches.
            day_offset = (c_idx * 7) % 40 + (l_idx * 285 // spine_count)
            ev_date = date_in_2026(day_offset)

            # ~10% carry (recorded @...)
            rec_date = date_in_2026(min(364, day_offset + 9)) if ((global_idx % 10) == 3) else None

            # 1..3 @entities per node
            ent_count = 1 + (global_idx % 3)
            start_e = (c_idx * 2 + l_idx) % len(ENTITIES)
            ents = [ENTITIES[(start_e + k) % len(ENTITIES)] for k in range(ent_count)]

            # ~5% carry - @source: citations
            sources: list[str] = []
            if (global_idx % 20) == 0:
                s_file, s_label = SOURCE_FILES[(global_idx // 20) % len(SOURCE_FILES)]
                sources.append(f'sources/{s_file}#L5-L6 "{s_label}"')

            batch_code = f"B{chr(65 + (c_idx % 26))}{1000 + l_idx}"
            machine_no = 1 + ((c_idx + l_idx) % 8)
            if ntype == "fact":
                content = f"{batch_code} 入库检验抽样记录 {l_idx + 1}，{machine_no} 号机台尺寸偏差 {(l_idx % 7) + 1}μm"
            elif ntype == "note":
                content = f"推演：{batch_code} 波动与 {machine_no} 号机台温区漂移相关，需核对温控曲线"
            elif ntype == "decision":
                content = f"决策：{batch_code} 批次执行分层复检，锁定 {machine_no} 号机台同批在制品"
            elif ntype == "outcome":
                content = f"结果：{batch_code} 复检后良率回升至 {94 + (l_idx % 6)}%，交付周期恢复"
            else:
                content = f"假说：{batch_code} 异常源于辅料湿度波动，待小批验证"

            node = GenNode(
                node_id=nid,
                case_idx=c_idx,
                local_idx=l_idx + 1,
                node_type=ntype,
                event_time=ev_date,
                entities=ents,
                is_folded=is_folded,
                recorded_at=rec_date,
                status="active",
                content=content,
                sources=sources,
            )
            c_nodes.append(node)
            active_spine_by_case[c_idx].append(node)
            all_nodes_by_id[nid] = node
            global_idx += 1

        # Connect spine chain inside the case
        for i in range(1, len(c_nodes)):
            add_edge(c_nodes[i - 1].node_id, c_nodes[i].node_id, "CAUSES", c_nodes[i])

        # Create falsified side-branches attached to spine nodes
        next_local = spine_count + 1
        for b_idx, hops in enumerate(branch_specs):
            anchor_idx = min(spine_count - 1, max(0, (b_idx * 5 + 1) % spine_count))
            anchor_node = c_nodes[anchor_idx]
            day_offset = (c_idx * 7) % 40 + (anchor_idx * 285 // spine_count) + 1
            ev_date = date_in_2026(day_offset)
            inv_date = date_in_2026(min(364, day_offset + 14))
            rec_date = date_in_2026(min(364, day_offset + 7)) if ((global_idx % 10) == 3) else None
            ents = [ENTITIES[(c_idx + b_idx) % len(ENTITIES)], ENTITIES[(c_idx + b_idx + 3) % len(ENTITIES)]]

            f_id = f"s-{c_idx:03d}-{next_local:04d}"
            f_node = GenNode(
                node_id=f_id,
                case_idx=c_idx,
                local_idx=next_local,
                node_type="idea",
                event_time=ev_date,
                entities=ents,
                is_folded=not unfolded,
                recorded_at=rec_date,
                invalidated_at=inv_date,
                status="falsified",
                content=f"假说：分支 {f_id} 推测异常来自外部电网谐波而非机台温漂",
            )
            add_edge(anchor_node.node_id, f_node.node_id, "CAUSES", f_node)
            c_nodes.append(f_node)
            all_nodes_by_id[f_id] = f_node
            falsified_roots.append(f_node)
            next_local += 1
            global_idx += 1

            prev_branch_node = f_node
            for h in range(hops):
                s_id = f"s-{c_idx:03d}-{next_local:04d}"
                s_type = ("note", "decision", "outcome")[h % 3]
                s_day = min(364, day_offset + (h + 1) * 4)
                s_ev = date_in_2026(s_day)
                s_rec = date_in_2026(min(364, s_day + 6)) if ((global_idx % 10) == 3) else None
                s_node = GenNode(
                    node_id=s_id,
                    case_idx=c_idx,
                    local_idx=next_local,
                    node_type=s_type,
                    event_time=s_ev,
                    entities=ents,
                    is_folded=False,
                    recorded_at=s_rec,
                    status="stale",
                    content=f"受证伪假说 #{f_id} 影响的下游推演步骤 {h + 1}（待重算）",
                )
                add_edge(prev_branch_node.node_id, s_node.node_id, "CAUSES", s_node)
                c_nodes.append(s_node)
                all_nodes_by_id[s_id] = s_node
                expected_stale_ids.add(s_id)
                prev_branch_node = s_node
                next_local += 1
                global_idx += 1

        cases_nodes.append(c_nodes)

    # Add principle link edges (~1.5% of edges, capped so we never exceed num_edges)
    remaining_edges = num_edges - len(edge_set)
    target_cross_case = round(num_edges * 0.30)
    target_prin_links = min(max(3, num_cases), max(0, remaining_edges - target_cross_case))

    for i in range(target_prin_links):
        if len(edge_set) >= num_edges:
            break
        c_idx = i % num_cases
        spine = active_spine_by_case[c_idx]
        owner = spine[(i * 3) % len(spine)]
        prin_id = PRINCIPLES[i % len(PRINCIPLES)][0]
        add_edge(owner.node_id, prin_id, "LINKS", owner)

    # Add intra-case skip edges (so total intra-case edges + links ~= 70% of num_edges)
    target_intra_total = num_edges - target_cross_case
    intra_attempts = 0
    while len(edge_set) < target_intra_total and intra_attempts < num_edges * 20:
        intra_attempts += 1
        c_idx = rng.randrange(num_cases)
        spine = active_spine_by_case[c_idx]
        if len(spine) < 3:
            continue
        dst_pos = rng.randrange(2, len(spine))
        max_back = min(dst_pos, 15)
        step_back = rng.randint(2, max_back)
        src_pos = dst_pos - step_back
        src_node = spine[src_pos]
        dst_node = spine[dst_pos]
        rel = "SUPPORTS" if (intra_attempts % 2 == 0) else "CAUSES"
        add_edge(src_node.node_id, dst_node.node_id, rel, dst_node)

    # Fill the remaining ~30% with cross-case edges between active spine nodes
    cross_attempts = 0
    while len(edge_set) < num_edges and cross_attempts < num_edges * 30:
        cross_attempts += 1
        if num_cases < 2:
            break
        src_c = rng.randrange(num_cases)
        dst_c = (src_c + rng.randint(1, num_cases - 1)) % num_cases
        src_spine = active_spine_by_case[src_c]
        dst_spine = active_spine_by_case[dst_c]
        src_node = src_spine[rng.randrange(len(src_spine))]
        dst_node = dst_spine[rng.randrange(len(dst_spine))]
        # Tie break by case and local index so same-day edges also form a DAG.
        if (src_node.event_time, src_c, src_node.local_idx) > (dst_node.event_time, dst_c, dst_node.local_idx):
            src_node, dst_node = dst_node, src_node
        rel = "SUPPORTS" if (cross_attempts % 3 != 0) else "CAUSES"
        add_edge(src_node.node_id, dst_node.node_id, rel, dst_node)

    if len(edge_set) != num_edges:
        die(f"could only construct {len(edge_set)} / {num_edges} unique edges")

    # Verify via BFS that transitive positive downstream from falsified_roots equals expected_stale_ids
    adj: dict[str, list[str]] = {}
    for src_id, dst_id, rel in edge_set:
        if rel in ("CAUSES", "SUPPORTS"):
            if all_nodes_by_id[src_id].event_time > all_nodes_by_id[dst_id].event_time:
                die(f"edge runs backwards in time: {src_id} -> {dst_id}")
            adj.setdefault(src_id, []).append(dst_id)
        elif rel == "DEPENDS_ON":
            adj.setdefault(dst_id, []).append(src_id)

    bfs_stale: set[str] = set()
    f_root_ids = {n.node_id for n in falsified_roots}
    q: deque[str] = deque(f_root_ids)
    visited = set(f_root_ids)
    while q:
        curr = q.popleft()
        for nxt in adj.get(curr, []):
            if nxt not in visited and nxt in all_nodes_by_id:
                visited.add(nxt)
                bfs_stale.add(nxt)
                q.append(nxt)

    if bfs_stale != expected_stale_ids:
        die(f"stale cascade mismatch: bfs={len(bfs_stale)} vs expected={len(expected_stale_ids)}")

    stats = {
        "nodes": num_nodes,
        "edges": len(edge_set),
        "cases": num_cases,
        "active_nodes": num_nodes - len(f_root_ids) - len(expected_stale_ids),
        "falsified_nodes": len(f_root_ids),
        "stale_nodes": len(expected_stale_ids),
        "principles": len(PRINCIPLES),
    }
    return cases_nodes, stats


KEYSTAVE_DIR_GITIGNORE = """# keystave:gitignore:begin v1
# Derived SQLite graph + FTS5 cache (rebuildable via `keystave rebuild` or on launch)
graph.sqlite
graph.sqlite-wal
graph.sqlite-shm

# Local secrets & per-machine session state (never commit API keys)
config.toml
tray-config.json
agent-sessions/
# keystave:gitignore:end
"""


def is_ephemeral_temp_path(target: Path) -> bool:
    posix = target.resolve().as_posix()
    tmp_root = Path(tempfile.gettempdir()).resolve().as_posix()
    return (
        posix.startswith("/tmp/")
        or posix.startswith("/private/tmp/")
        or posix.startswith("/var/folders/")
        or posix.startswith("/private/var/folders/")
        or posix.startswith(tmp_root + "/")
    )


def register_stress_project(target: Path, project_meta: dict) -> None:
    env_home = os.environ.get("KEYSTAVE_HOME", "").strip()
    if env_home:
        ks_home = Path(env_home).expanduser().resolve()
    elif is_ephemeral_temp_path(target):
        return
    else:
        ks_home = (Path.home() / ".keystave").resolve()

    ks_home.mkdir(parents=True, exist_ok=True)
    projects_file = ks_home / "projects.json"
    entries: list[dict] = []
    if projects_file.is_file():
        try:
            loaded = json.loads(projects_file.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                entries = loaded
        except json.JSONDecodeError:
            entries = []

    resolved_path = str(target.resolve())
    project_id = str(project_meta["project_id"])
    record = {
        "project_id": project_id,
        "path": resolved_path,
        "name": str(project_meta["name"]),
        "mode": str(project_meta["mode"]),
        "description": str(project_meta["description"]),
    }

    updated = False
    deduped: list[dict] = []
    for item in entries:
        if not isinstance(item, dict):
            continue
        if item.get("project_id") == project_id or item.get("path") == resolved_path:
            if not updated:
                deduped.append(record)
                updated = True
        else:
            deduped.append(item)
    if not updated:
        deduped.append(record)

    projects_file.write_text(
        json.dumps(deduped, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def write_project_files(
    workspace_root: Path,
    project_id: str,
    project_name: str,
    cases_nodes: list[list[GenNode]],
    stats: dict[str, int],
    force: bool,
    register: bool = True,
) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", project_id):
        die("project-id must be a single project slug")
    # Never nest a generated project inside an initialized project's source root.
    if (workspace_root / ".keystave" / "project.json").is_file():
        workspace_root = workspace_root.parent

    target = workspace_root / project_id
    if target.exists():
        if not force:
            die(f"{target} already exists (pass --force to replace it)")
        shutil.rmtree(target)

    ks_dir = target / ".keystave"
    (ks_dir / "cases").mkdir(parents=True, exist_ok=True)
    (ks_dir / "principles").mkdir(parents=True, exist_ok=True)
    (ks_dir / "modes").mkdir(parents=True, exist_ok=True)
    (ks_dir / ".gitignore").write_text(KEYSTAVE_DIR_GITIGNORE, encoding="utf-8")

    project_meta = {
        "keystave": {"format": 1, "written_by": "0.1.0"},
        "project_id": project_id,
        "name": project_name,
        "mode": "decision_os",
        "description": (
            f"自动生成的压测项目（{stats['nodes']} 节点 / {stats['edges']} 边 / "
            f"{stats['cases']} 案卷），用于画布性能基准测试与帧率门禁验证。"
        ),
    }
    meta_json = json.dumps(project_meta, ensure_ascii=False, indent=2) + "\n"
    (ks_dir / "project.json").write_text(meta_json, encoding="utf-8")

    # Write .keystave/principles/core-principles.md
    prin_lines = [
        "---",
        'principles_set: "core-principles"',
        "---",
        "",
        "# 核心经验与决策原则库",
        "",
    ]
    for pid, title, tags, content in PRINCIPLES:
        tags_str = ", ".join(f'"{t}"' for t in tags)
        prin_lines.extend(
            [
                f"## [principle] #{pid} {title}",
                f"- tags: [{tags_str}]",
                '- derived_from: ["stress-case-001"]',
                f"- content: {content}",
                "",
            ]
        )
    (ks_dir / "principles" / "core-principles.md").write_text(
        "\n".join(prin_lines), encoding="utf-8"
    )

    # Write source notes directly at <target>/*.md
    for fname, title in SOURCE_FILES:
        src_lines = [
            f"# {title}",
            "",
            "> 类型：压测源笔记 / 自动生成",
            "",
        ]
        for nodes in cases_nodes:
            for node in nodes:
                if not node.sources or not node.sources[0].startswith(f"sources/{fname}#"):
                    continue
                first = len(src_lines) + 1
                node.sources[0] = f'sources/{fname}#L{first}-L{first + 1} "{title}"'
                src_lines.extend([f"批次流水 {node.node_id} · {node.event_time}", node.content])
        (target / fname).write_text("\n".join(src_lines) + "\n", encoding="utf-8")

    # Write .keystave/cases/*.md
    for c_idx, c_nodes in enumerate(cases_nodes):
        case_id = f"stress-case-{c_idx + 1:03d}"
        track = TRACKS[c_idx % len(TRACKS)]
        title = f"压测案卷 {c_idx + 1:03d}：{track} 批次质量与决策链路（{len(c_nodes)} 节点）"
        summary = f"自动生成的 {len(c_nodes)} 节点压测案卷（{track}），覆盖因果链、跨案卷支撑与证伪级联。"
        lines = [
            "---",
            f'case_id: "{case_id}"',
            f'title: "{title}"',
            f'track: "{track}"',
            'tags: ["stress", "generated"]',
            'status: "active"',
            f'summary: "{summary}"',
            "---",
            "",
            f"# {title}",
            "",
            "## 批次时间线与处置",
        ]
        for node in c_nodes:
            lines.extend(node.to_markdown_lines())
        (ks_dir / "cases" / f"{case_id}.md").write_text(
            "\n".join(lines) + "\n", encoding="utf-8"
        )

    if register:
        register_stress_project(target, project_meta)
    return target


def directory_digest(root: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(root.rglob("*")):
        if p.is_file() and not p.name.startswith("graph.sqlite"):
            rel = p.relative_to(root).as_posix()
            h.update(rel.encode("utf-8"))
            h.update(b"\0")
            h.update(p.read_bytes())
            h.update(b"\0")
    return h.hexdigest()


def run_self_check() -> int:
    print("Running gen-stress-project.py --self-check (200 nodes, 400 edges, 6 cases, seed=42)...")
    env = os.environ.copy()
    fallback_sdk = Path("/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk")
    if "SDKROOT" not in env and fallback_sdk.is_dir():
        env["SDKROOT"] = str(fallback_sdk)

    with tempfile.TemporaryDirectory(prefix="ks-stress-check-") as tmp:
        workspace_dir = Path(tmp) / "workspace"
        env["KEYSTAVE_HOME"] = str(Path(tmp) / "ks-home")

        cases_1, stats_1 = generate_graph(200, 400, 6, seed=42)
        proj_dir = write_project_files(
            workspace_dir,
            "proj-stress-check",
            "压测自检项目",
            cases_1,
            stats_1,
            force=True,
            register=False,
        )
        digest_1 = directory_digest(proj_dir)

        cases_2, stats_2 = generate_graph(200, 400, 6, seed=42)
        proj_dir_2 = write_project_files(
            workspace_dir,
            "proj-stress-check",
            "压测自检项目",
            cases_2,
            stats_2,
            force=True,
            register=False,
        )
        digest_2 = directory_digest(proj_dir_2)
        if digest_1 != digest_2 or stats_1 != stats_2:
            die("determinism check failed: two runs with seed=42 produced different files")

        subprocess.run(
            ["cargo", "run", "-q", "-p", "ks", "--", "rebuild", "--vault", str(proj_dir)],
            cwd=REPO_ROOT,
            env=env,
            check=True,
            stdout=subprocess.DEVNULL,
        )
        res = subprocess.run(
            ["cargo", "run", "-q", "-p", "ks", "--", "status", "--vault", str(proj_dir)],
            cwd=REPO_ROOT,
            env=env,
            check=True,
            capture_output=True,
            text=True,
        )
        overview = json.loads(res.stdout)
        actual_nodes = (
            overview["active_nodes"] + overview["falsified_nodes"] + overview["stale_nodes"]
        )
        if actual_nodes != stats_1["nodes"]:
            die(f"node count mismatch: status={actual_nodes} vs expected={stats_1['nodes']}")
        if overview["total_edges"] != stats_1["edges"]:
            die(f"edge count mismatch: status={overview['total_edges']} vs expected={stats_1['edges']}")
        if overview["total_cases"] != stats_1["cases"]:
            die(f"case count mismatch: status={overview['total_cases']} vs expected={stats_1['cases']}")
        if overview["falsified_nodes"] != stats_1["falsified_nodes"]:
            die(
                f"falsified count mismatch: status={overview['falsified_nodes']} "
                f"vs expected={stats_1['falsified_nodes']}"
            )
        if overview["stale_nodes"] != stats_1["stale_nodes"]:
            die(
                f"stale count mismatch: status={overview['stale_nodes']} "
                f"vs expected={stats_1['stale_nodes']}"
            )

        print(
            f"  [ok] determinism digest={digest_1[:16]}… "
            f"nodes={actual_nodes} (active={overview['active_nodes']}, "
            f"falsified={overview['falsified_nodes']}, stale={overview['stale_nodes']}) "
            f"edges={overview['total_edges']} cases={overview['total_cases']}"
        )
    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate deterministic large-scale stress projects into a Keystave vault."
    )
    parser.add_argument(
        "--vault",
        default="./demo-vault",
        help="target vault root (default: ./demo-vault)",
    )
    parser.add_argument(
        "--preset",
        choices=tuple(PRESETS.keys()),
        help="standard or dense scale preset",
    )
    parser.add_argument("--nodes", type=int, help="custom node count")
    parser.add_argument("--edges", type=int, help="custom edge count")
    parser.add_argument("--cases", type=int, help="custom case count")
    parser.add_argument("--seed", type=int, default=42, help="RNG seed (default: 42)")
    parser.add_argument("--project-id", help="override target project_id")
    parser.add_argument("--no-register", action="store_true", help="leave all project registries untouched")
    parser.add_argument("--unfolded", action="store_true", help="include all ideas in the initial canvas")
    parser.add_argument("--json", action="store_true", help="write the generated project's expectations as JSON")
    parser.add_argument(
        "--force",
        action="store_true",
        help="overwrite the target project directory if it already exists",
    )
    parser.add_argument(
        "--self-check",
        action="store_true",
        help="run a 200-node determinism + `keystave rebuild/status` verification and exit",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.self_check:
        return run_self_check()

    if args.preset:
        preset = PRESETS[args.preset]
        num_nodes = args.nodes or int(preset["nodes"])
        num_edges = args.edges or int(preset["edges"])
        num_cases = args.cases or int(preset["cases"])
        project_id = args.project_id or str(preset["project_id"])
        project_name = str(preset["name"])
    else:
        if not (args.nodes and args.edges and args.cases):
            die("specify either --preset or --nodes N --edges E --cases C")
        num_nodes = args.nodes
        num_edges = args.edges
        num_cases = args.cases
        project_id = args.project_id or f"proj-stress-{num_nodes}"
        project_name = f"压测图谱（{num_nodes} 节点 / {num_edges} 边 / {num_cases} 案卷）"

    vault_root = Path(args.vault).expanduser().resolve()
    cases_nodes, stats = generate_graph(num_nodes, num_edges, num_cases, args.seed, args.unfolded)
    target = write_project_files(
        vault_root,
        project_id,
        project_name,
        cases_nodes,
        stats,
        force=args.force,
        register=not args.no_register,
    )
    if args.json:
        print(json.dumps({"id": project_id, "seed": args.seed, "source_files": len(SOURCE_FILES), **stats}))
        return 0
    print(
        f"Generated {project_id} at {target}\n"
        f"  cases={stats['cases']} nodes={stats['nodes']} "
        f"(active={stats['active_nodes']}, falsified={stats['falsified_nodes']}, stale={stats['stale_nodes']}) "
        f"edges={stats['edges']} seed={args.seed}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
