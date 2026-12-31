# Schemas, Domain Modes & Theme Manifests

- **Entry points**:
  - Rust core: `crates/keystave-core/src/{ast,mode,canvas_theme}*.rs`, [`crates/keystave-core/src/canvas_theme/`](../../crates/keystave-core/src/canvas_theme), [`crates/keystave-core/assets/modes/`](../../crates/keystave-core/assets/modes), [`crates/keystave-core/assets/canvas-themes/`](../../crates/keystave-core/assets/canvas-themes)
  - Desktop TS: [`apps/desktop/src/modeCatalog.ts`](../../apps/desktop/src/modeCatalog.ts), [`apps/desktop/src/workbench/project/projectModes.ts`](../../apps/desktop/src/workbench/project/projectModes.ts), [`apps/desktop/src/workbench/project/builtinModes.generated.ts`](../../apps/desktop/src/workbench/project/builtinModes.generated.ts), [`apps/desktop/src/workbench/canvas/theme/builtinThemes.generated.ts`](../../apps/desktop/src/workbench/canvas/theme/builtinThemes.generated.ts)
- **Tests**: `ast`, `mode` & `canvas_theme` tests in `keystave-core`; [`mode_ids.rs`](../../crates/keystave-core/tests/mode_ids.rs); [`datasets_corpus.rs`](../../crates/keystave-core/tests/datasets_corpus.rs); [`m3_acceptance.rs`](../../crates/keystave-renderer/tests/m3_acceptance.rs); [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts); [`canvasSemanticColors.test.ts`](../../apps/desktop/src/workbench/canvas/canvasSemanticColors.test.ts)
- **Related**: vault tiers, SQLite DDL & bi-temporal rules: [`storage-and-bitemporal.md`](../arch/storage-and-bitemporal.md); canvas style modules & runtime blending: [`canvas-engine.md`](../modules/canvas-engine.md); theme-invariant layer/status semantics: [`frontend-and-canvas.md` §3](frontend-and-canvas.md#3-canvas-visual-semantics)

---

## 1. Case & Principle Markdown AST Grammar

### 1.1 `cases/*.md` Syntax

Mainline case nodes and principles share one project-wide ID namespace. Each `case_id` and each `principles_set` identifies one document in its tier. An explicit upsert can edit its own document's node. Duplicate IDs in a request or file, and attempts to take IDs from another document, fail before graph replacement. An external collision reports the ID and competing paths. Resolve ambiguous references in the original documents before retrying sync or rebuild. Core never renumbers existing references automatically.

External MCP mainline upserts require a stable non-empty ID. For anonymous inspector and built-in assistant writes Core reserves explicit IDs in the batch and searches from `<class-prefix>-101` after syncing Markdown, including folded nodes outside the scene. Explicit additions in the inspector fail on collision. The UI takes the final ID from the write result.

[Core allocation](../../crates/keystave-core/src/vault/identity.rs) runs under the project write lock. A new case starts with the first free `f-NNN`, capture uses `<prefix>-auto-NN`, and source extraction uses `<prefix>-src-NN`. Internal references follow the newly allocated IDs. Standalone offline drafts include a deterministic suffix. Source capture retains explicit edges when remapping IDs and adding the citation. Self-references and unknown targets fail before writing. When appending to an existing case, its title, status and other frontmatter stay intact. [Workbench tests](../../crates/keystave-renderer/tests/case_identity.rs) cover creation order and replay.

[Offline structuring](../../crates/keystave-core/src/router.rs) groups wrapped text by paragraphs, list items, speaker labels and explicit date or role changes. Headings travel with the next passage. Long paragraphs may split at sentence boundaries. It never derives edges from order or recall. When using a local model, the prompt asks for each explicit causal step in its own node and the direct cause IDs on the result. Conditional risks stay conditional. [Corpus tests](../../crates/keystave-core/tests/router_offline.rs) check text retention.

Case and branch node text occupies one line. Core reparses the candidate Markdown before committing an upsert. It verifies the expected IDs, content, dates, lifecycle, metadata, relations and sources. A multiline step, a text prefix parsed as metadata or a node hidden inside an unclosed fence rejects the entire write. [Round-trip tests](../../crates/keystave-core/tests/what_if_identity.rs) also check promotion rollback.

Ordinary node edits preserve status and the original recording, falsification and review dates. Only lifecycle actions change invalidation and revalidation. A patch preserves omitted metadata and can explicitly clear event time, entities or sources. The [write contract](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol) covers edge replacement.

```markdown
---
case_id: "2026-q2-search-migration"
title: "Q2 Search Index Migration Review"
track: "Core-Platform"
tags: ["search", "latency", "sqlite"]
status: "active"
summary: "Switched local recall index to SQLite FTS5 trigram after benchmark falsified the external vector daemon hypothesis"
---

## 2026-04 Benchmark & Root Cause
- [fact] #f-101 @2026-04-10 @SearchService @[Query Planner] Cold-start latency reached 420ms on 1,000-node vaults
  - @source: sources/2026-04-10-bench-notes.md#L4-L12 "Q2 benchmark log"
- [idea] #n-301 @2026-04-11 @SearchService (folded, falsified @2026-04-14) External vector daemon is required for sub-10ms CJK recall
- [note] #i-201 @2026-04-14 @SearchService (settled) SQLite FTS5 trigram achieves 1.8ms p99 recall without IPC overhead
  - <- causes: #f-101
  - ! falsifies: #n-301
- [decision] #d-401 @2026-04-15 @SearchService Adopt embedded SQLite WAL + FTS5 trigram as the default index
  - <- causes: #i-201
  - -> links: #prin-001
```

1. **Node line**: `- [<kind>] #<node_id> [@<event_time>] [@<entity_name> | @[<Entity Name>]...] [(<modifier>...)] <content>`
   - `[<kind>]`: NFKC + ASCII-lowercased scenario vocabulary tag (`fact`, `note`, `idea`, `question`, `option`, `decision`, `outcome`, `goal`, `principle`, Chinese mode tags, or custom `[自定义词]`), mapped via `ModeSchema::resolve_kind` to one of the 8 fixed semantic classes (`NodeClass` in §2) or `unclassified`.
   - `#<node_id>`: Node ID (`#f-101` or `#case_id/node_id`). Auto-generated IDs derive their ASCII prefix deterministically from the resolved `NodeClass` (`NodeClass::id_prefix` in `mode.rs`, mirrored by `DEFAULT_CLASS_ID_PREFIXES` / `resolveNodeIdPrefix` in `modeCatalog.ts`: `evidence -> f`, `claim -> c`, `question -> q`, `option -> o`, `decision -> d`, `outcome -> r`, `goal -> g`, `principle -> p`, `unclassified -> n`) across offline structuring, source extraction, built-in assistant upserts, and the node inspector dialog.
   - `@<event_time>`: Token starting with a digit (ISO-8601 date/timestamp). When omitted inline, `AstNode::effective_event_time()` inherits a normalized ISO date (`YYYY-MM-DD` or `YYYY-MM` parsed by `extract_date_from_section_heading` from `YYYY-MM-DD`, `YYYY/MM/DD`, `YYYY.MM.DD`, `YYYY-MM`, or `YYYY年M月(D日)?`) from the enclosing `## <heading>` during SQLite indexing—without injecting `@date` into the Markdown line (preserving byte-exact round-trip). Priority: `explicit inline @date` > `enclosing ## heading date` > `None (Undated)`.
   - `@<entity_name>` / `@[<Entity Name>]`: Bare token starting with a non-digit, or bracketed `@[...]` for entities containing spaces or starting with a digit.
   - `(<modifier>, ...)`: Optional modifiers `folded`, `draft` / `working` / `settled` (`Maturity`, omitted when equal to the `kind` default), `recorded @YYYY-MM-DD`, `falsified @YYYY-MM-DD`, `revalidated @YYYY-MM-DD`, `stale`:
     - `recorded @…` (`nodes.recorded_at`, transaction time): resolved by `keystave_core::resolve_recorded_at`—explicit caller `recorded_at` wins; otherwise a **new** node gets `keystave_core::local_today()` and a **rewritten** node keeps its first recorded date. Emitted into Markdown only when it differs from `@<event_time>`. Hand-written nodes without the modifier index as effective event time, else `1970-01-01T00:00:00Z` (`sync_case_doc`), and keep that fallback on rewrite.
     - `falsified @…` (`nodes.invalidated_at`): defaults to `keystave_core::local_today()` when omitted ([PIT-35](../lessons/pitfalls.md)).
     - `revalidated @…` (`nodes.revalidated_at`): written by `Vault::revalidate` / `revalidate_stale_node`, keeping `status = 'active'` and halting upstream `stale` cascades across sync and rebuild.
   - **Fault-tolerant Markdown isolation**: `parse_case_markdown` skips fenced code blocks (`` ``` `` / `~~~`), HTML comments (`<!-- ... -->`), and GFM task items (`- [ ]`, `- [x]`, `- [X]`). Malformed bullets missing `#<id>` are preserved verbatim as `BodyBlock::RawParagraph` and never abort file parsing.
2. **2-space indented sub-items**:
   - Positive edges: `- <- causes: #id1, #id2`, `- <- supports: #id1`, `- <- depends_on: #id1`, `- -> links: #prin-001`
   - Negative edges: `- ! falsifies: #target1`, `- ! supersedes: #old1`
   - Inactive cause metadata on the effect uses `- @cause-review: #<cause_id> <status> <revision>`. Status is `pending` for review, `retired` for a new automatic withdrawal or `withdrawn` for a human or legacy withdrawal. The revision is a hexadecimal BLAKE3 digest. The AST keeps these records separately from edge groups. They survive Markdown round trips and contribute no edges to the graph on sync or rebuild. An asserted cause keeps its ordinary `<- causes` syntax.
   - On an organizer effect, `- @cause-proof: #<cause_id> <cause_stamp> <effect_stamp>` stores one proof per endpoint. A proof is a 64-hex stamp. For a separate cross-note statement it can be `<claim>+<observation>`, two 64-hex stamps checked independently. Each stamp contains a locator, offset, length and digest of the event, ordered endpoint labels and cited facts. High offset nibble F marks V5. Bits 27 and 26 indicate a human decision and use of a passage separate from the observation. For a span of n nonblank lines, the low 26 bits encode the zero-based locator position i, or n + i when a textual qualifier needs full fact verification. Earlier offsets are always below n.
   - Only manual approval can accept a dispute. Inactive stamps identify events. Restoring an edge needs fresh proof. Stamps grant no write authority. Older stamps and unstamped cases retain their original bytes. Verified historical bindings live in the derived cache. See [correction handling](../arch/storage-and-bitemporal.md#31-automatic-extraction).
   - An additional attestation uses `- @cause-source: #<cause_id> <stamp> sources/<path>#L<start>[-L<end>]` on the effect. The 64-hex stamp covers the referenced passage. The unquoted path may contain spaces. Active and pending pairs can cite several notes. Withdrawal drops those extra citations. This metadata adds no edges or write authority.
   - Source citation: `- @source: sources/<subpath>.{md,markdown,txt}[#L<start>[-L<end>]] ["<label>"]`

### 1.2 `principles/*.md` Syntax

Heading `## [principle] #<prin_id> <title>` followed by bullet keys `- tags: [...]`, `- derived_from: [...]`, `- content: <text>`. Distillation keeps an empty `derived_from` empty and checks the parsed record before saving. The title occupies one line. Multiline or quote-delimited prose uses a JSON string so a heading inside the content cannot start a second record. Updates replace only parsed heading and field lines. Promotion verifies a complete readable record in the destination before commit. An unclosed fence or comment rolls the entire change back, including source removal.

### 1.3 What-if branches

Each `.keystave/what-if/<slug>.md` declares its own `branch: what-if/<slug>` and `parent: main`. A name has one file. A new branch or clone gets a fresh UUID in `generation_id`. Edits and undo preserve the stored value. For a missing or invalid UUID, the index uses `legacy-` followed by the BLAKE3 digest of the original Markdown bytes. An edit changes this fallback identity without inserting a key in the header. See [branch writes](ipc-and-mcp-contracts.md#command-specific-checks).

---

## 2. Semantic Classes & Domain Mode Schemas (`.keystave/modes/*.yml`, `schema: 1`)

Every node separates three orthogonal axes:
- **`class` (`NodeClass`, engine semantics)**: `evidence`, `claim`, `question`, `option`, `decision`, `outcome`, `goal`, `principle` (+ `unclassified` for undeclared custom tags). Recall, principle detection, grounds traversal (`grounds_of`), and agent rules operate strictly on `class`.
- **`kind` (open scenario vocabulary)**: Any author or mode tag (`[现象]`, `[根因]`, `[decision]`, ...), resolved via `ModeSchema::resolve_kind` (`mode.rs`) and `resolveKindFromModeSchema` (`modeCatalog.ts`).
- **`maturity` (`Maturity`)**: `draft | working | settled` (orthogonal to truth-maintenance `status` and view flag `is_folded`). Layout `rank ∈ 1..6` derives from `class` (overridable per mode/kind) and is read solely by layout & 2.5D/3D altitude.

Built-in modes live in [`crates/keystave-core/assets/modes/*.yml`](../../crates/keystave-core/assets/modes) (`_core.yml` + 7 scenarios in `BUILTIN_MODE_IDS`, grouped into 4 `#new-proj-theme-tabs`: `universal`, `strategy`, `humanistic`, `creative`); `builtinModes.generated.ts` is generated via `KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core mode`.

| Theme Tab | Mode ID | Scenario Title | Representative Domain `kinds` (`evidence` / `claim` / `question` / `option` / `decision` / `outcome` / `goal` / `principle`) | `@实体` Scope |
| :--- | :--- | :--- | :--- | :--- |
| **通用全景** (`universal`) | `universal_core` | **全维通用：个人万象记录** | `记录` / `剖析`、`灵感` / `疑问` / `预案` / `定夺` / `结果` / `目标` / `准则` | `人物/地点/领域` |
| **工程与博弈** (`strategy`) | `adr_architect` | **系统架构：决策与排障复盘** | `现象` / `根因` / `排查` / `权宜` / `决议` / `修复` / `SLO` / `红线` | `服务/模块/指标` |
| **工程与博弈** (`strategy`) | `venture_decision` | **筹划博弈：商业与财富操盘** | `局势` / `推演` / `变数` / `预案` / `拍板` / `盈亏` / `回报目标` / `纪律` | `项目/标的/对手方` |
| **求真与复盘** (`humanistic`) | `research_inquiry` | **抽丝剥茧：深度背调与求真** | `线索` / `推论` / `疑点` / `核查路径` / `定论` / `证伪结果` / `求真命题` / `模型` | `主体/信源/维度` |
| **求真与复盘** (`humanistic`) | `decision_os` | **知行破局：习惯与心智重塑** | `痛点` / `觉察`、`闪念` / `纠结` / `实验` / `抉择` / `验证` / `愿景` / `心法` | `习惯/技能/触发点` |
| **专题与叙事** (`creative`) | `knowledge_inquiry` | **格物致知：读书与思想碰撞** | `摘录` / `思辨` / `存疑` / `视角` / `新解` / `践行` / `研读主题` / `通识` | `著作/命题/作者` |
| **专题与叙事** (`creative`) | `narrative_engine` | **造物叙事：故事与世界观构建** | `设定` / `伏笔` / `悬念` / `脑洞` / `人物抉择` / `名场面` / `动机` / `法则` | `角色/阵营/地点` |

### 2.1 Resolution, Flattened Snapshots & Forward Schema Guard

- **Single project mode**: Active mode is stored solely in `<project_dir>/.keystave/project.json` (`mode`); legacy frontmatter `mode:` keys in `cases/*.md` are preserved losslessly on disk and ignored.
- **5-step deterministic `resolve_kind` (zero substring guessing)**:
  1. Trim + NFKC + ASCII lowercase (`normalize_kind_key`);
  2. Active project mode's `kinds` keys and `aliases`;
  3. `_core.yml` base vocabulary (`fact`, `note`, `idea`, `question`, `option`, `decision`, `outcome`, `goal`, `principle`);
  4. Standard 8 `NodeClass` English names;
  5. Otherwise `NodeClass::Unclassified` (surfaced in `Vault::overview.unclassified_kinds` with `{ kind, count, case_ids }`).
- **User Mode Library (`~/.keystave/modes/*.yml`)**: Built-in YAMLs may declare `extends: _core` (up to 4 hops), and personal templates live in `~/.keystave/modes/<id>.yml` (`save_user_library_mode_in_home`, `delete_user_library_mode_in_home`; built-in IDs and `_core` cannot be overwritten, and parent modes extended by others cannot be deleted).
- **Project snapshots.** Initialization and draft application write flattened snapshots (`extends` omitted, `origin` stamped) into `<project_dir>/.keystave/modes/<id>.yml`. `set_active_project_mode` preserves an existing project copy and creates a missing one from the library. Switching and applying both save undo images of project metadata and mode YAML, reclassify the graph and update affected [branch projections](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol) in one batch. Markdown and the canvas theme stay unchanged. A cached, self-contained mode requires a matching file digest even when its ID stays the same.
- **Forward version guard (`format_versions.rs`)**: `MODE_SCHEMA = 1`, `PROJECT_FORMAT = 1` (`project.json` stamps `"keystave": { "format": 1, "written_by": ... }` while preserving unknown keys via `#[serde(flatten)] extra`). A newer mode or project makes the project [read-only](../arch/storage-and-bitemporal.md#1-colocated-multi-project-vault-layout). The mode header check also works for reordered YAML with kinds this build cannot decode.

### 2.2 Streamlined Schema Lint (`GraphDb::lint_findings`)

Non-blocking structural & semantic checks run in [`graph.rs`](../../crates/keystave-core/src/graph.rs) (`Vault::lint_findings`, `keystave lint`, and `keystave_overview` with `include_findings: true`). Per-rule severity overrides live in the mode's `lint:` map (`off` | `info` | `warn`).

| Code | Default | Condition |
| :--- | :--- | :--- |
| `decision_without_grounds` | `warn` | Active case `decision` with 0 incoming positive grounds (`CAUSES` / `SUPPORTS` / `DEPENDS_ON`) and no `@source` |
| `settled_but_stale` | `warn` | Node with `maturity == settled` and `status` in (`stale`, `falsified`) |
| `claim_without_evidence` | `info` | Active non-`draft` case `claim` with 0 incoming positive grounds and no `@source` |
| `outcome_orphan` | `info` | Non-falsified case `outcome` with 0 incident edges |
| `goal_without_path` | `info` | Active case `goal` with no incident edge to any `decision`, `option`, or `claim` |
| `principle_without_derivation` | `info` | Active `principle` with 0 incident edges, no `@source`, and empty `derived_from` |
| `unclassified_kind` | `info` | Case node whose `class` resolved to `unclassified` (quick-fixable via `classify_unclassified_kind`) |
| `reversed_evidence_grounding` | `warn` | `CAUSES` or `SUPPORTS` edge from `claim` to `evidence` (`decision`/`option` → `evidence` is allowed) |
| `falsifies_question` | `warn` | `FALSIFIES` edge targeting a `question` node |
| `self_loop_edge` | `warn` | Edge where `source_id == target_id` |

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
