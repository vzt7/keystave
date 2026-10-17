# Module: Domain Mode Schemas (`.keystone/modes/*.yml`)

## 1. Layer 1–5 Mapping Across Built-in Modes

| Layer | `decision_os` (Venture/Decision) | `narrative_engine` (Fiction/Script) | `adr_architect` (Architecture/SRE) | Default Folded | Mesh Shape | Elevation |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Layer 1** | `fact` | `canon` | `metric`, `incident` | `false` | `sphere` | `0.0` |
| **Layer 2** | `note` | `foreshadow`, `thread` | `hypothesis` | `false` | `octahedron` | `1.0` |
| **Layer 3** | `idea` | `draft` | `workaround` | `true` | `capsule` | `-0.5` |
| **Layer 4** | `decision`, `outcome` | `scene`, `payoff` | `decision`, `milestone` | `false` | `monolith` | `2.0` |
| **Layer 5** | `principle` | `world_lore` | `guideline` | `false` | `hex_prism` | `3.0` |

---

## 2. Mode YAML Schema

Each `.keystone/modes/<mode_id>.yml` file specifies:
- `id`, `name`, `description`
- `layers.<1..5>`:
  - `label`: Display name
  - `node_types`: Allowed lowercase `[<node_type>]` tags
  - `default_folded`: Boolean (`true` for Layer 3 scratch nodes)
  - `mesh_shape`: `sphere` | `octahedron` | `capsule` | `monolith` | `hex_prism`
  - `elevation_offset`: Float Y/Z elevation offset
- `structuring_guide`: Prompt instructions used by `keystone_upsert` and built-in BYOK structuring.
