# Schemas, Domain Modes & Theme Manifests

- **Owns**: `crates/keystave-core/src/{ast,mode,canvas_theme}*.rs`, [`crates/keystave-core/src/canvas_theme/`](../../crates/keystave-core/src/canvas_theme), [`crates/keystave-core/assets/canvas-themes/`](../../crates/keystave-core/assets/canvas-themes), [`apps/desktop/src/workbench/project/projectModes.ts`](../../apps/desktop/src/workbench/project/projectModes.ts)
- **Tests**: `ast`, `mode` & `canvas_theme` tests in `keystave-core`; [`mode_ids.rs`](../../crates/keystave-core/tests/mode_ids.rs); [`datasets_corpus.rs`](../../crates/keystave-core/tests/datasets_corpus.rs); [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs); [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts); [`canvasSemanticColors.test.ts`](../../apps/desktop/src/workbench/canvas/canvasSemanticColors.test.ts)
- **Related**: vault tiers, SQLite DDL & bi-temporal rules: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); canvas style modules & runtime blending: [`canvas-engine.md`](../modules/canvas-engine.md); theme-invariant layer/status semantics: [`frontend-and-canvas.md` §3](frontend-and-canvas.md#3-canvas-visual-semantics)

---

## 1. Case & Principle Markdown AST Grammar

### 1.1 `cases/*.md` Syntax

```markdown
---
case_id: "2026-q2-search-migration"
title: "Q2 Search Index Migration Review"
mode: "decision_os"
track: "Core-Platform"
tags: ["search", "latency", "sqlite"]
status: "active"
summary: "Switched local recall index to SQLite FTS5 trigram after benchmark falsified the external vector daemon hypothesis"
---

## 2026-04 Benchmark & Root Cause
- [fact] #f-101 @2026-04-10 @SearchService Cold-start latency reached 420ms on 1,000-node vaults
  - @source: sources/2026-04-10-bench-notes.md#L4-L12 "Q2 benchmark log"
- [idea] #n-301 @2026-04-11 @SearchService (folded, falsified @2026-04-14) External vector daemon is required for sub-10ms CJK recall
- [note] #i-201 @2026-04-14 @SearchService SQLite FTS5 trigram achieves 1.8ms p99 recall without IPC overhead
  - <- causes: #f-101
  - ! falsifies: #n-301
- [decision] #d-401 @2026-04-15 @SearchService Adopt embedded SQLite WAL + FTS5 trigram as the default index
  - <- causes: #i-201
  - -> links: #prin-001
```

1. **Node line**: `- [<node_type>] #<node_id> [@<event_time>] [@<entity_name>...] [(<modifier>...)] <content>`
   - `[<node_type>]`: Case-insensitive tag (`fact`, `note`, `idea`, `decision`, `outcome`, Chinese mode tags, or custom `[自定义词]`), mapped to `Layer 1..5` (§2).
   - `#<node_id>`: Node ID (`#f-101` or `#case_id/node_id`).
   - `@<event_time>`: Token starting with a digit (ISO-8601 date/timestamp). When omitted inline, `AstNode::effective_event_time()` inherits a normalized ISO date (`YYYY-MM-DD` or `YYYY-MM` parsed by `extract_date_from_section_heading` from `YYYY-MM-DD`, `YYYY/MM/DD`, `YYYY.MM.DD`, `YYYY-MM`, or `YYYY年M月(D日)?`) from the enclosing `## <heading>` during SQLite indexing—without injecting `@date` into the Markdown line (preserving byte-exact round-trip). Priority: `explicit inline @date` > `enclosing ## heading date` > `None (Undated)`.
   - `@<entity_name>`: Token starting with a non-digit.
   - `(<modifier>, ...)`: Optional modifiers `folded`, `recorded @YYYY-MM-DD`, `falsified @YYYY-MM-DD`, `revalidated @YYYY-MM-DD`, `stale`:
     - `recorded @…` (`nodes.recorded_at`, transaction time): resolved by `keystave_core::resolve_recorded_at`—explicit caller `recorded_at` wins; otherwise a **new** node gets `keystave_core::local_today()` and a **rewritten** node keeps its first recorded date. Emitted into Markdown only when it differs from `@<event_time>`. Hand-written nodes without the modifier index as effective event time, else `1970-01-01T00:00:00Z` (`sync_case_doc`), and keep that fallback on rewrite.
     - `falsified @…` (`nodes.invalidated_at`): defaults to `keystave_core::local_today()` when omitted ([PIT-35](../lessons/pitfalls.md)).
     - `revalidated @…` (`nodes.revalidated_at`): written by `Vault::revalidate` / `revalidate_stale_node`, keeping `status = 'active'` and halting upstream `stale` cascades across sync and rebuild.
2. **2-space indented sub-items**:
   - Positive edges: `- <- causes: #id1, #id2`, `- <- supports: #id1`, `- <- depends_on: #id1`, `- -> links: #prin-001`
   - Negative edges: `- ! falsifies: #target1`, `- ! supersedes: #old1`
   - Source citation: `- @source: sources/<subpath>.{md,markdown,txt}[#L<start>-L<end>] ["<label>"]`

### 1.2 `principles/*.md` Syntax

Heading `## [principle] #<prin_id> <title>` followed by bullet keys `- tags: [...]`, `- derived_from: [...]`, `- content: <text>`.

---

## 2. Domain Mode Schemas (`.keystave/modes/*.yml`)

Keystave organizes domain scenarios into **4 Theme Tabs** (`#new-proj-theme-tabs`: `universal`, `strategy`, `humanistic`, `creative`) and **7 Focused Scenarios** (`#new-proj-mode-cards`). Chinese semantic tags, English tags, and arbitrary custom `[自定义词]` tags map deterministically to the 5-layer causal DAG:

| Theme Tab | Mode ID | Scenario Title | Layer 1 (`sphere`, `0.0`) | Layer 2 (`octahedron`, `1.0`) | Layer 3 (`capsule`, `-0.5`, folded) | Layer 4 (`monolith`, `2.0`) | Layer 5 (`hex_prism`, `3.0`) | `@实体` Scope |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tab 1: 通用全景** (`universal`) | `universal_core` | **全维通用 · 个人万象记录** *(Default)* | `记录`, `事件`, `fact` | `剖析`, `洞察`, `note`, `hypothesis` | `灵感`, `待办`, `idea` | `定夺`, `结果`, `decision`, `outcome` | `准则`, `铁律`, `principle` | `@人物/地点/领域 · 支持自定义标签` |
| **Tab 2: 工程与博弈** (`strategy`) | `adr_architect` | **系统架构 · 决策与排障复盘** | `现象`, `指标`, `故障`, `metric`, `incident` | `根因`, `假说`, `推演`, `hypothesis` | `排查`, `权宜`, `workaround` | `决议`, `里程碑`, `修复`, `decision`, `milestone` | `规范`, `红线`, `guideline` | `@服务/模块/指标` |
| **Tab 2: 工程与博弈** (`strategy`) | `venture_decision` | **筹划博弈 · 商业与财富操盘** | `局势`, `情报`, `fact` | `推演`, `赔率`, `note`, `hypothesis` | `变数`, `预案`, `idea` | `拍板`, `复盘`, `盈亏`, `decision` | `纪律`, `护城河`, `principle` | `@项目/标的/对手方` |
| **Tab 3: 求真与复盘** (`humanistic`) | `research_inquiry` | **抽丝剥茧 · 深度背调与求真** | `线索`, `实证`, `fact` | `推论`, `归因`, `note`, `hypothesis` | `疑点`, `反例`, `idea` | `定论`, `证伪`, `decision`, `outcome` | `模型`, `定律`, `principle` | `@主体/信源/维度` |
| **Tab 3: 求真与复盘** (`humanistic`) | `decision_os` | **知行破局 · 习惯与心智重塑** | `痛点`, `经历`, `fact` | `盲区`, `觉察`, `note`, `hypothesis` | `实验`, `闪念`, `idea` | `验证`, `抉择`, `结果`, `decision` | `内化`, `心法`, `principle` | `@习惯/技能/触发点` |
| **Tab 4: 专题与叙事** (`creative`) | `knowledge_inquiry` | **格物致知 · 读书与思想碰撞** | `摘录`, `fact` | `思辨`, `note`, `hypothesis` | `存疑`, `idea` | `新解`, `结果`, `decision`, `outcome` | `通识`, `principle` | `@著作/命题/作者` |
| **Tab 4: 专题与叙事** (`creative`) | `narrative_engine` | **造物叙事 · 故事与世界观构建** | `设定`, `canon`, `world_lore` | `伏笔`, `clue`, `foreshadow`, `thread` | `脑洞`, `draft` | `名场面`, `回收`, `scene`, `payoff` | `法则`, `theme`, `principle` | `@角色/阵营/地点` |

### 2.1 Tag Mixing, Custom Tag Inference & Mode Resolution

- **Cross-scenario mixing & custom tags**: Any built-in tag mixes freely across modes (`ModeSchema::resolve_node_type` falls back across all layers). Any `[自定义词]` followed by `#node-id` (e.g. `- [体检] #body-01`, `- [养生铁律] #rule-01`) infers its layer via `infer_custom_tag_layer` (`mode.rs`) and `classifyNodeTagSubkind` (`codemirrorKeystavePlugin.ts`), defaulting to Layer 1 (`fact` / `sphere`).
- **Mode YAML contract**: Each `.keystave/modes/<mode_id>.yml` defines `id`, `name`, `description`, `layers.<1..5>` (`label`, `node_types`, `default_folded`, `mesh_shape` ∈ `sphere | octahedron | capsule | monolith | hex_prism`, `elevation_offset`), and `structuring_guide`. Canvas 3D silhouettes follow `mesh_shape` via `selectNodeMeshArchetype`, never raw `node_type` strings ([`frontend-and-canvas.md` §3.2](frontend-and-canvas.md#32-node-forms)).
- **Resolution (`ModeSchema::load_from_vault`)**: Loads `.keystave/modes/<mode>.yml` when present, else `ModeSchema::builtin`. `Vault::init` writes all 7 built-ins (`BUILTIN_MODE_IDS`: `universal_core`, `decision_os`, `venture_decision`, `research_inquiry`, `knowledge_inquiry`, `narrative_engine`, `adr_architect`). Custom modes are additional `modes/<id>.yml` files (`[a-z0-9_-]`).
  - Writes refuse unknown modes (`ModeSchema::require_known` on `Vault::upsert` / `set_active_project_mode`; `ModeSchema::require_builtin` on `open_or_init_project_directory`). There is no `root_cause` mode (use `research_inquiry` or `adr_architect`).
  - Hand-written cases naming an unknown `mode` still load under `decision_os` and surface in `Vault::overview.unknown_modes` (`case_id`, `mode`).
  - Switching projects never alters the vault-wide canvas theme (§3).

---

## 3. Canvas Theme Manifest (Schema 1)

Built-in presets live only in [`crates/keystave-core/assets/canvas-themes/*.yml`](../../crates/keystave-core/assets/canvas-themes), embedded via `include_str!`; `builtinThemes.generated.ts` is generated from them (`KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core canvas_theme`). Theme files are pure data (parsed colors, numbers, and slug module IDs—never CSS, markup, or remote code) and style the canvas alone while HUD chrome stays Editorial Obsidian ([`DESIGN.md`](../../DESIGN.md)).

### 3.1 Precedence & Manifest Shape

1. Built-in order (`BUILTIN_THEME_FILES`): `studio` (`DEFAULT_CANVAS_THEME_ID`), `cosmos`, `sky`, `metropolis`, `oasis`.
2. Custom files in `~/.keystave/themes/<id>.yml` and optional `<project_dir>/.keystave/themes/<id>.yml` (`.yaml` allowed; file stem must equal `id`). A file matching a built-in `id` overrides it (`source: vault`); `extends` resolves up to 4 steps across custom then built-in layers, seeded from `SHARED_TOKEN_DEFAULTS` + `MODULE_DEFAULTS` + `DERIVED_TOKENS`.
3. Active theme ID is persisted in `~/.keystave/config.toml` under `[vault] default_theme` (`m3_exit_gate_3_realtime_theme_switching_under_16ms`); broken files emit diagnostics without failing load, falling back to `studio`.

```yaml
schema: 1
id: my-night
extends: cosmos
name: { zh: 我的夜色, en: My Night }
tokens:
  accent.primary: "#7AA2F7"
  caption.pillStroke: "rgba(122, 162, 247, 0.30)"
modules:
  backdrop3d: flagstone
  territory3d: carbon
  edge: ribbon
  card: { use: outline, params: { radius: 2 } }
  # `sdf_world: oasis` sets backdrop3d / territory3d / sculpture3d together
```

### 3.2 Token Catalog (`TOKEN_KINDS`, 21 tokens)

| Token | Kind & Default | Read by |
| :--- | :--- | :--- |
| `canvas.ground` | hex | 2D ground; 3D ground behind WebGL2 floor; host `background_color` |
| `canvas.grid` | hex (derived: ground +6% white) | 2D world-locked grid |
| `accent.primary` | hex | territory dots, toolbar dot, default active accent |
| `accent.core` | hex | glow and crown of Canvas2D fallback meshes |
| `surface.wall` / `surface.wallPrinciple` / `surface.deck` / `surface.deckPrinciple` | hex | Canvas2D fallback territory slab; host slab color (`surface.deck`) |
| `surface.plate3d` | hex | plate behind expanded 3D detail card |
| `surface.card` / `surface.cardRaised` | hex (derived from `surface.plate3d` / +4% white) | 2D card body, header band, and 2D territory fills/headers |
| `caption.pillFill` / `caption.pillStroke` | color (`pillStroke` nullable) | resting 3D caption pill (`null`: weight-scaled white hairline) |
| `tier.principle` | hex, `#EDE8D9` | principle territory label/tint and 3D principle caption dot |
| `ink.primary` / `ink.body` / `ink.muted` / `ink.faint` | hex (`#FAF9F5` / `#D4D2CA` / `#A09D96` / `#6C6A64`) | 2D card, territory, and `DETAIL_CARD_COLORS` text ladder |
| `branch.palette` | `auto` or 6 hex colors | resolved by host into 6 `branch_palette` swatches (§3.3) |
| `motion.transitionSec` | number `0.1..2`, `0.44` | cross-dissolve duration when switching to this theme |
| `material.accentMix` | number `0..1`, `0.38` | share of status/layer accent in WebGL sculpture body (`u_accentMix`) |

### 3.3 Validation Rules & Auto Branch Palettes

Status colors (`falsified` `#F43F5E`, `stale` `#F59E0B`, dimmed `#52525B`) are fixed constants, never theme tokens. Validation checks Euclidean distance `ΔE_OK` in OKLab (hue gaps apply when both colors have OKLCH chroma > 0.04):

- `accent.primary` and `tier.principle` vs status colors: `ΔE_OK ≥ 0.15` and hue gap `≥ 30°`.
- Explicit `branch.palette` colors vs status colors, `accent.primary`, `tier.principle`: `ΔE_OK ≥ 0.07` and hue gap `≥ 30°`; pairwise `ΔE_OK ≥ 0.05`. (`branch.palette: auto` in `auto_branch_hues` picks 6 hues at OKLCH `L 0.74, C 0.14` outside `45°` of status colors and `30°` of `accent.primary`/`tier.principle`, matched by HUD fallback `WHAT_IF_BRANCH_PALETTES`.)
- `ink.body` / `ink.muted` on `surface.card`: WCAG contrast `≥ 7:1` / `≥ 4.5:1`.
- Calm background rules (`canvasSemanticColors.test.ts`): `canvas.ground` stays within `0.02` OKLCH L of Studio with chroma `≤ 0.02`; decks/floors never animate (`u_time` unused) and patterns fade via `ksPatternFade` / `fwidth` before moiré; horizon fog starts past `u_sceneReach`.

### 3.4 Built-in Themes & Branch Palettes

| Id | Name | `canvas.ground` | `accent.primary` | `surface.card` | `backdrop3d` / `territory3d` / `sculpture3d` | `mesh_family` / `territory_props` | `edge` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `studio` *(default)* | 石墨工作台 Graphite Studio | `#0E0E10` | `#E8E4DA` | `#151518` | `dotgrid` / `graphite` / `plaster` | `plaster` / `none` | `solid` |
| `cosmos` | 深空星图 Deep Cosmos | `#0B0E15` | `#5AB8F5` | `#11151D` | `starchart` / `indigo` / `orrery` | `plaster` / `astrolabe` | `filament` |
| `sky` | 等高线图 Contour Map | `#071213` | `#5CCB8F` | `#0D191A` | `topo` / `slate` / `terrace` | `frosted` / `survey` | `ribbon` |
| `metropolis` | 赛博夜城 Cyber Metropolis | `#0F0D15` | `#8F7CFF` | `#16141D` | `motherboard` / `carbon` / `mainframe` | `boardgame` / `helipad` | `packet` |
| `oasis` | 砂岩石庭 Sandstone Court | `#130F0C` | `#2CC5B8` | `#1A1613` | `flagstone` / `sandstone` / `obelisk` | `contour` / `courtyard` | `solid` |

Every built-in uses `backdrop2d: dots`, `card: obsidian`, and `branch.palette: auto` (`builtin_branch_palettes_follow_the_auto_rule`):
- `studio`: `#A7B541` `#67C377` `#00C6B8` `#00BCEC` `#79A9FF` `#B995F6`
- `cosmos`: `#A7B541` `#58C481` `#00C5C8` `#90A3FF` `#C391EE` `#DC89D5`
- `sky`: `#A7B541` `#00C1DE` `#41B6F8` `#81A7FF` `#B098FA` `#D48BDF`
- `metropolis`: `#99B94E` `#62C37A` `#00C7AB` `#00C3D3` `#2DB9F3` `#DC89D5`
- `oasis`: `#91BB54` `#52C585` `#34B8F5` `#71ACFF` `#9D9EFF` `#DC89D5`
