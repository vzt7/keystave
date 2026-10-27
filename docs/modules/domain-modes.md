# Module: Domain Mode Schemas (`.keystone/modes/*.yml`)

## 1. Layer 1–5 Mapping Across Humanistic Scenarios

Keystone provides **4 humanistic & cognitive scenarios** in the UI (`#create-project-modal > #new-proj-mode-cards`), while retaining backward compatibility with legacy `adr_architect` schemas in `keystone-core`. Both **Chinese semantic tags** (recommended in Chinese UI & starter templates) and **English tags** map deterministically to the 5-layer causal DAG:

| Layer | `decision_os` (人生与自我成长) | `kinship_chronicle` (关系与家族纪事) | `knowledge_inquiry` (读书与思想漫游) | `narrative_engine` (故事与世界观) | Default Folded | Mesh Shape | Elevation |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Layer 1** | `经历`, `fact` | `往事`, `fact` | `摘录`, `fact` | `设定`, `canon`, `world_lore` | `false` | `sphere` | `0.0` |
| **Layer 2** | `觉察`, `note`, `hypothesis` | `心结`, `note`, `hypothesis` | `思辨`, `note`, `hypothesis` | `伏笔`, `clue`, `foreshadow`, `thread` | `false` | `octahedron` | `1.0` |
| **Layer 3** | `闪念`, `idea` | `轶事`, `idea` | `存疑`, `idea` | `脑洞`, `draft` | `true` | `capsule` | `-0.5` |
| **Layer 4** | `抉择`, `结果`, `decision`, `outcome` | `转折`, `结果`, `decision`, `outcome` | `新解`, `结果`, `decision`, `outcome` | `名场面`, `回收`, `scene`, `payoff` | `false` | `monolith` | `2.0` |
| **Layer 5** | `心法`, `principle` | `家风`, `principle` | `通识`, `principle` | `法则`, `theme`, `principle` | `false` | `hex_prism` | `3.0` |

### `@实体` Scope per Scenario
- `decision_os` (**人生与自我成长**): `@人物` / `@阶段`
- `kinship_chronicle` (**关系与家族纪事**): `@家人` / `@挚友`
- `knowledge_inquiry` (**读书与思想漫游**): `@著作` / `@学者` / `@命题`
- `narrative_engine` (**故事与世界观**): `@角色` / `@阵营` / `@地点`

---

## 2. Mode YAML Schema & UI Integration

Each `.keystone/modes/<mode_id>.yml` file specifies:
- `id`, `name`, `description`
- `layers.<1..5>`:
  - `label`: Display name
  - `node_types`: Allowed `[<node_type>]` tags (Chinese semantic tags + English aliases)
  - `default_folded`: Boolean (`true` for Layer 3 scratch nodes)
  - `mesh_shape`: `sphere` | `octahedron` | `capsule` | `monolith` | `hex_prism`
  - `elevation_offset`: Float Y/Z elevation offset
- `structuring_guide`: Prompt instructions used by `keystone_upsert` and built-in BYOK structuring.

### UI & Workbench Behavior
1. **Scenario Card Selector (`#new-proj-mode-cards`)**: `#create-project-modal` renders a 2×2 card grid (`[data-proj-mode-card]`) displaying each scenario's description, `@实体` scope pill, and 5-layer Chinese tag chain preview (`[经历] → [觉察] → [闪念] → [抉择] → [心法]`, etc.), synced with `#new-proj-mode-hint-bar` and hidden `<select id="new-proj-mode" class="ks-sr-only">`.
2. **Starter Template Linkage**: `create_project` and `create_markdown_file` generate starter `cases/01-kickoff.md` and `cases/<slug>.md` using the project mode's Chinese semantic node tags.
3. **Live-Preview & Canvas Tag Resolution**: `resolveChineseNodeTypeLabel` in `codemirrorKeystonePlugin.ts` renders Chinese semantic labels in both CodeMirror 6 pills and 2D/3D canvas node headers.
4. **Visual Theme Decoupling**: Switching projects (`switch_project`) preserves the user's chosen 3D visual theme (`maquette`, `glass`, `tabletop`, `terrain`) rather than overriding it from the project's domain mode.
