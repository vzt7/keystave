# Module: Domain Mode Schemas (`.keystave/modes/*.yml`)

## 1. 4-Theme × 7-Scenario Taxonomy & 5-Layer Mapping

Keystave organizes domain scenarios into **4 Theme Tabs** (`#new-proj-theme-tabs`: `universal`, `strategy`, `humanistic`, `creative`) and **7 Focused Scenarios** (`#new-proj-mode-cards`), while retaining backward compatibility with legacy aliases (`self_mastery`, `relationship_bond`, `kinship_chronicle` via `LEGACY_PROJECT_MODE_PRESETS` and `ModeSchema::builtin`).

Both **Chinese semantic tags**, **English tags**, and **arbitrary user-defined custom `[自定义词]` tags** map deterministically to the 5-layer causal DAG:

| Theme Tab | Mode ID | Scenario Title | Layer 1 (`sphere`, `0.0`) | Layer 2 (`octahedron`, `1.0`) | Layer 3 (`capsule`, `-0.5`, folded) | Layer 4 (`monolith`, `2.0`) | Layer 5 (`hex_prism`, `3.0`) | `@实体` Scope |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tab 1: 通用全景** (`universal`) | `universal_core` | **全维通用 · 个人万象记录** *(Default)* | `记录`, `事件`, `fact` | `剖析`, `洞察`, `note`, `hypothesis` | `灵感`, `待办`, `idea` | `定夺`, `结果`, `decision`, `outcome` | `准则`, `铁律`, `principle` | `@人物/地点/领域 · 支持自定义标签` |
| **Tab 2: 工程与博弈** (`strategy`) | `adr_architect` | **系统架构 · 决策与排障复盘** | `现象`, `指标`, `故障`, `metric`, `incident` | `根因`, `假说`, `推演`, `hypothesis` | `排查`, `权宜`, `workaround` | `决议`, `里程碑`, `修复`, `decision`, `milestone` | `规范`, `红线`, `guideline` | `@服务/模块/指标` |
| **Tab 2: 工程与博弈** (`strategy`) | `venture_decision` | **筹划博弈 · 商业与财富操盘** | `局势`, `情报`, `fact` | `推演`, `赔率`, `note`, `hypothesis` | `变数`, `预案`, `idea` | `拍板`, `复盘`, `盈亏`, `decision` | `纪律`, `护城河`, `principle` | `@项目/标的/对手方` |
| **Tab 3: 求真与复盘** (`humanistic`) | `research_inquiry` | **抽丝剥茧 · 深度背调与求真** | `线索`, `实证`, `fact` | `推论`, `归因`, `note`, `hypothesis` | `疑点`, `反例`, `idea` | `定论`, `证伪`, `decision`, `outcome` | `模型`, `定律`, `principle` | `@主体/信源/维度` |
| **Tab 3: 求真与复盘** (`humanistic`) | `decision_os` (`self_mastery`) | **知行破局 · 习惯与心智重塑** | `痛点`, `经历`, `fact` | `盲区`, `觉察`, `note`, `hypothesis` | `实验`, `闪念`, `idea` | `验证`, `抉择`, `结果`, `decision` | `内化`, `心法`, `principle` | `@习惯/技能/触发点` |
| **Tab 4: 专题与叙事** (`creative`) | `knowledge_inquiry` | **格物致知 · 读书与思想碰撞** | `摘录`, `fact` | `思辨`, `note`, `hypothesis` | `存疑`, `idea` | `新解`, `结果`, `decision`, `outcome` | `通识`, `principle` | `@著作/命题/作者` |
| **Tab 4: 专题与叙事** (`creative`) | `narrative_engine` | **造物叙事 · 故事与世界观构建** | `设定`, `canon`, `world_lore` | `伏笔`, `clue`, `foreshadow`, `thread` | `脑洞`, `draft` | `名场面`, `回收`, `scene`, `payoff` | `法则`, `theme`, `principle` | `@角色/阵营/地点` |

### Cross-Scenario Mixing & Custom `[自定义词]` Tag Derivation
1. **Cross-Scenario Tag Mixing**: Any node tag from any of the 10 built-in modes can be freely mixed inside a single document (`universal_core` includes all built-in tags natively, and `ModeSchema::resolve_node_type` falls back across all layers).
2. **Arbitrary Custom Tag Derivation**: Users can write any custom `[自定义词]` followed by `#node-id` (e.g., `- [体检] #body-01`, `- [梦境] #dream-02`, `- [养生铁律] #rule-01`). `infer_custom_tag_layer` in `crates/keystave-core/src/mode.rs` and `classifyNodeTagSubkind` in `apps/desktop/src/codemirrorKeystavePlugin.ts` automatically infer the semantic layer (Layers 1–5) from suffix/keyword heuristics, defaulting to Layer 1 (`fact` / `sphere`) when no heuristic matches.

---

## 2. Mode YAML Schema & UI Integration

Each `.keystave/modes/<mode_id>.yml` file specifies:
- `id`, `name`, `description`
- `layers.<1..5>`:
  - `label`: Display name
  - `node_types`: Allowed `[<node_type>]` tags (Chinese semantic tags + English aliases)
  - `default_folded`: Boolean (`true` for Layer 3 scratch nodes)
  - `mesh_shape`: `sphere` | `octahedron` | `capsule` | `monolith` | `hex_prism`. Each node carries its layer's shape, and the canvas picks the 3D sculpture archetype from it (`selectNodeMeshArchetype` / `sculpture_archetype`: `sphere` fact, `octahedron` / `capsule` note, `monolith` decision, `hex_prism` principle; any other shape falls back to the layer), never from the `node_type` string.
  - `elevation_offset`: Float Y/Z elevation offset
- `structuring_guide`: Prompt instructions used by `keystave_upsert` and built-in BYOK structuring.

Resolution (`ModeSchema::load_from_vault` in [`mode.rs`](../../crates/keystave-core/src/mode.rs)): a case's frontmatter `mode` loads `modes/<mode>.yml` when the file exists, else the built-in of that id. `Vault::init` writes all ten built-ins (`universal_core`, `self_mastery`, `decision_os`, `relationship_bond`, `kinship_chronicle`, `venture_decision`, `research_inquiry`, `knowledge_inquiry`, `narrative_engine`, `adr_architect`). A custom mode is any further `modes/<id>.yml` (`[a-z0-9_-]` id). Writes refuse a mode the vault cannot load (`ModeSchema::require_known`): `keystave_upsert` / `Vault::upsert` with such a `case_meta.mode`, `set_active_project_mode`, and `create_project` (built-ins only). A hand-written case whose frontmatter names an unknown mode still loads with the `decision_os` schema, and `Vault::overview` (`keystave_overview`, the snapshot's `overview`) lists it in `unknown_modes` (`case_id`, `mode`). There is no `root_cause` mode; root-cause work fits `research_inquiry` or `adr_architect`, or a custom mode file.

### UI & Workbench Behavior
1. **Theme Tab Switcher & Scenario Card Selector (`#new-proj-theme-tabs` + `#new-proj-mode-cards`)**: `#create-project-modal` groups the 7 core scenarios under 4 theme tabs (`通用全景` default, `工程与博弈`, `求真与复盘`, `专题与叙事`) with monochrome SVG stroke icons (`.ks-proj-theme-tab-icon` and `.ks-proj-mode-icon` to the left of each tab/scenario title, replacing circular status dots) and no redundant `"已选..."` hint bar (`#new-proj-mode-hint-bar` removed). Each card displays the scenario's description, `@实体` scope pill, and 5-layer Chinese tag chain preview, synced with hidden `<select id="new-proj-mode" class="ks-sr-only">`.
2. **Multi-File & Directory Batch Import + Non-MD Asset Compatibility (`#new-proj-import-md-zone`, `planBatchProjectImport`, `classifyImportedFile`)**: `#create-project-modal` supports selecting multiple `.md` files (`#new-proj-import-md-input`, `#new-proj-import-md-btn`), importing an entire directory (`#new-proj-import-dir-input`, `#new-proj-import-dir-btn` with `webkitdirectory`), or dragging and dropping files/folders. Free-form `.md` files are stored in `sources/<slug>.md` and automatically converted by AI into structured causal cases (`cases/<slug>.md`) with `- @source: sources/<slug>.md#L<start>-L<end>` provenance; non-Markdown attachments (`asset_image`, `asset_document`, `asset_data`, `asset_binary` such as images or PDFs) are classified and registered under `assets/<file>` (`registerProjectAssets`) with `- @source: assets/<file>` linkage for forward-compatible media/attachment support.
3. **Contextual Source Extraction & Programmatic Batch AI Conversion (`#source-manuscript-bar`, `#ai-convert-sources-btn`, `#ai-convert-overwrite-modal`, `evaluateAiConversionPlan`)**: In the default UI, source-to-node extraction is triggered contextually from `#source-manuscript-bar` (`#extract-source-to-case-btn` `提炼为节点` → `#source-extract-confirm-popover`) when viewing any `sources/*.md` note (`#ai-convert-sources-btn` in the docs panel `.sidebar-primary-docs` is kept `hidden` in `index.html` while its programmatic batch conversion flow and `#ai-convert-overwrite-modal` remain wired for batch source imports and tests). Whenever target `cases/<slug>.md` files already exist (`requiresOverwriteConfirmation = true`), `#ai-convert-overwrite-modal` prompts the user to choose between overwriting existing cases (`#confirm-overwrite-ai-convert-btn`, snapshotted in `mutation_log` for 1-click Undo) or converting only new unconverted source files (`#skip-overwrite-ai-convert-btn`).
4. **Top-Right Multi-File Project & Source Export (`#top-export-project-btn`, `#export-project-modal`, `buildProjectExportPackage`)**: `.topbar-right` includes `#top-export-project-btn` (`导出`), opening `#export-project-modal` with multi-file export scopes (`sources_only` 仅导出源文件 `sources/*.md`, `project_bundle` 整体导出项目包, `active_doc` 仅导出当前文档) and granular content checkboxes (`#export-include-sources-cb`, `#export-include-derived-cb` 是否包含源文件以外的结构化内容, `#export-include-assets-cb` 是否包含非 MD 附件资源).
5. **Starter Template Linkage**: `create_project` and `create_markdown_file` generate starter `cases/01-kickoff.md` and `cases/<slug>.md` using the project mode's Chinese semantic node tags.
6. **Live-Preview & Canvas Tag Resolution**: `resolveChineseNodeTypeLabel` and `scanKeystaveLineTokens` in `codemirrorKeystavePlugin.ts` render Chinese semantic labels (including custom `[自定义词]` tags) in both CodeMirror 6 pills and 2D/3D canvas node headers.
7. **Visual Theme Decoupling**: Switching projects (`switch_project`) preserves the user's chosen canvas theme (`cosmos`, `sky`, `metropolis`, `oasis`, `studio`, or a vault theme) rather than overriding it from the project's domain mode.
