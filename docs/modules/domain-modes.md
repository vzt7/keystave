# Module: Domain Mode Schemas (`.keystave/modes/*.yml`)

## 1. 4-Theme × 8-Scenario Taxonomy & 5-Layer Mapping

Keystave organizes domain scenarios into **4 Theme Tabs** (`#new-proj-theme-tabs`: `universal`, `humanistic`, `strategy`, `creative`) and **8 Core Scenarios** (`#new-proj-mode-cards`), while retaining backward compatibility with legacy aliases (`self_mastery`, `adr_architect`).

Both **Chinese semantic tags**, **English tags**, and **arbitrary user-defined custom `[自定义词]` tags** map deterministically to the 5-layer causal DAG:

| Theme Tab | Mode ID | Scenario Title | Layer 1 (`sphere`, `0.0`) | Layer 2 (`octahedron`, `1.0`) | Layer 3 (`capsule`, `-0.5`, folded) | Layer 4 (`monolith`, `2.0`) | Layer 5 (`hex_prism`, `3.0`) | `@实体` Scope |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tab 1: 通用全景** (`universal`) | `universal_core` | **全维通用 · 个人万象记录** *(Default)* | `记录`, `事件`, `fact` | `剖析`, `洞察`, `note`, `hypothesis` | `灵感`, `待办`, `idea` | `定夺`, `结果`, `decision`, `outcome` | `准则`, `铁律`, `principle` | `@人物/地点/领域 · 支持自定义标签` |
| **Tab 2: 修身与识人** (`humanistic`) | `decision_os` (`self_mastery`) | **知行破局 · 习惯与心智重塑** | `痛点`, `经历`, `fact` | `盲区`, `觉察`, `note`, `hypothesis` | `实验`, `闪念`, `idea` | `验证`, `抉择`, `结果`, `decision` | `内化`, `心法`, `principle` | `@习惯/技能/触发点` |
| **Tab 2: 修身与识人** (`humanistic`) | `relationship_bond` | **观人于微 · 关系经营与识人** | `言行`, `相处`, `fact` | `底色`, `品性`, `note`, `hypothesis` | `磨合`, `试探`, `idea` | `分寸`, `深交`, `断联`, `decision` | `识人经`, `界限`, `principle` | `@人物/圈层/阶段` |
| **Tab 2: 修身与识人** (`humanistic`) | `kinship_chronicle` | **家族寻根 · 口述史与人物立传** | `口述`, `往事`, `旧物`, `fact` | `渊源`, `心结`, `note`, `hypothesis` | `疑云`, `轶事`, `idea` | `考证`, `转折`, `传承`, `decision` | `家训`, `家风`, `principle` | `@家人/辈分/故地` |
| **Tab 3: 筹划与求真** (`strategy`) | `venture_decision` | **筹划博弈 · 商业与财富操盘** | `局势`, `情报`, `fact` | `推演`, `赔率`, `note`, `hypothesis` | `变数`, `预案`, `idea` | `拍板`, `复盘`, `盈亏`, `decision` | `纪律`, `护城河`, `principle` | `@项目/标的/对手方` |
| **Tab 3: 筹划与求真** (`strategy`) | `research_inquiry` | **抽丝剥茧 · 深度背调与求真** | `线索`, `实证`, `fact` | `推论`, `归因`, `note`, `hypothesis` | `疑点`, `反例`, `idea` | `定论`, `证伪`, `decision`, `outcome` | `模型`, `定律`, `principle` | `@主体/信源/维度` |
| **Tab 4: 思想与叙事** (`creative`) | `knowledge_inquiry` | **格物致知 · 读书与思想碰撞** | `摘录`, `fact` | `思辨`, `note`, `hypothesis` | `存疑`, `idea` | `新解`, `结果`, `decision`, `outcome` | `通识`, `principle` | `@著作/命题/作者` |
| **Tab 4: 思想与叙事** (`creative`) | `narrative_engine` | **造物叙事 · 故事与世界观构建** | `设定`, `canon`, `world_lore` | `伏笔`, `clue`, `foreshadow`, `thread` | `脑洞`, `draft` | `名场面`, `回收`, `scene`, `payoff` | `法则`, `theme`, `principle` | `@角色/阵营/地点` |

### Cross-Scenario Mixing & Custom `[自定义词]` Tag Derivation
1. **Cross-Scenario Tag Mixing**: Any node tag from any of the 8 built-in scenarios can be freely mixed inside a single document (`universal_core` includes all built-in tags natively, and `ModeSchema::resolve_node_type` falls back across all layers).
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
1. **Theme Tab Switcher & Scenario Card Selector (`#new-proj-theme-tabs` + `#new-proj-mode-cards`)**: `#create-project-modal` groups the 8 scenarios under 4 theme tabs (`通用全景` default, `修身与识人`, `筹划与求真`, `思想与叙事`) with monochrome SVG stroke icons (`.ks-proj-theme-tab-icon` and `.ks-proj-mode-icon` to the left of each tab/scenario title, replacing circular status dots) and no redundant `"已选..."` hint bar (`#new-proj-mode-hint-bar` removed). Each card displays the scenario's description, `@实体` scope pill, and 5-layer Chinese tag chain preview, synced with hidden `<select id="new-proj-mode" class="ks-sr-only">`.
2. **Multi-File & Directory Batch Import + Non-MD Asset Compatibility (`#new-proj-import-md-zone`, `planBatchProjectImport`, `classifyImportedFile`)**: `#create-project-modal` supports selecting multiple `.md` files (`#new-proj-import-md-input`, `#new-proj-import-md-btn`), importing an entire directory (`#new-proj-import-dir-input`, `#new-proj-import-dir-btn` with `webkitdirectory`), or dragging and dropping files/folders. Free-form `.md` files are stored in `sources/<slug>.md` and automatically converted by AI into structured causal cases (`cases/<slug>.md`) with `- @source: sources/<slug>.md#L<start>-L<end>` provenance; non-Markdown attachments (`asset_image`, `asset_document`, `asset_data`, `asset_binary` such as images or PDFs) are classified and registered under `assets/<file>` (`registerProjectAssets`) with `- @source: assets/<file>` linkage for forward-compatible media/attachment support.
3. **Contextual Source Extraction & Programmatic Batch AI Conversion (`#source-manuscript-bar`, `#ai-convert-sources-btn`, `#ai-convert-overwrite-modal`, `evaluateAiConversionPlan`)**: In the default UI, source-to-node extraction is triggered contextually from `#source-manuscript-bar` (`#extract-source-to-case-btn` `提炼为节点` → `#source-extract-confirm-popover`) when viewing any `sources/*.md` note (`#ai-convert-sources-btn` in `#sidebar-panel-docs` is kept `hidden` in `index.html` while its programmatic batch conversion flow and `#ai-convert-overwrite-modal` remain wired for batch source imports and tests). Whenever target `cases/<slug>.md` files already exist (`requiresOverwriteConfirmation = true`), `#ai-convert-overwrite-modal` prompts the user to choose between overwriting existing cases (`#confirm-overwrite-ai-convert-btn`, snapshotted in `mutation_log` for 1-click Undo) or converting only new unconverted source files (`#skip-overwrite-ai-convert-btn`).
4. **Top-Right Multi-File Project & Source Export (`#top-export-project-btn`, `#export-project-modal`, `buildProjectExportPackage`)**: `.topbar-right` includes `#top-export-project-btn` (`导出`), opening `#export-project-modal` with multi-file export scopes (`sources_only` 仅导出源文件 `sources/*.md`, `project_bundle` 整体导出项目包, `active_doc` 仅导出当前文档) and granular content checkboxes (`#export-include-sources-cb`, `#export-include-derived-cb` 是否包含源文件以外的结构化内容, `#export-include-assets-cb` 是否包含非 MD 附件资源).
5. **Starter Template Linkage**: `create_project` and `create_markdown_file` generate starter `cases/01-kickoff.md` and `cases/<slug>.md` using the project mode's Chinese semantic node tags.
6. **Live-Preview & Canvas Tag Resolution**: `resolveChineseNodeTypeLabel` and `scanKeystaveLineTokens` in `codemirrorKeystavePlugin.ts` render Chinese semantic labels (including custom `[自定义词]` tags) in both CodeMirror 6 pills and 2D/3D canvas node headers.
7. **Visual Theme Decoupling**: Switching projects (`switch_project`) preserves the user's chosen canvas theme (`cosmos`, `sky`, `metropolis`, `oasis`, `studio`, or a vault theme) rather than overriding it from the project's domain mode.
