# Protocols & IPC Specification

## 1. External MCP Tools (`ks mcp` over stdio JSON-RPC)

| Tool | Purpose |
| :--- | :--- |
| `keystone_recall` | Hybrid recall across FTS5, `@entity` trajectories, `as_of_time` bi-temporal slice, N-hop causal edges, and matched `principles/*.md` |
| `keystone_upsert` | Weave structured nodes/edges into `cases/<case_id>.md`, snapshot `mutation_log`, and sync SQLite + 3D layout in `<5ms` |
| `keystone_invalidate` | Mark target node `falsified`, record `invalidated_at`, insert `--[FALSIFIES]->` edge, and cascade `stale` to downstream dependents |
| `keystone_branch_what_if` | Create sandbox branch `what-if/<slug>` from a pivot node in SQLite without mutating mainline `.md` |
| `keystone_overview` | Return cases, tracks, top `@entity` counts, `stale` node count, and recent mutations |

### 1.1 `keystone_recall` Schema
```json
{
  "type": "object",
  "properties": {
    "query": { "type": "string" },
    "entities": { "type": "array", "items": { "type": "string" } },
    "case_ids": { "type": "array", "items": { "type": "string" } },
    "tags": { "type": "array", "items": { "type": "string" } },
    "as_of_time": { "type": "string", "description": "ISO-8601 timestamp for historical knowledge snapshot" },
    "hop_depth": { "type": "integer", "default": 2 },
    "include_principles": { "type": "boolean", "default": true }
  }
}
```

### 1.2 `keystone_upsert` Schema
```json
{
  "type": "object",
  "required": ["case_id", "nodes"],
  "properties": {
    "case_id": { "type": "string" },
    "case_meta": {
      "type": "object",
      "properties": {
        "title": { "type": "string" },
        "track": { "type": "string" },
        "tags": { "type": "array", "items": { "type": "string" } },
        "status": { "type": "string", "enum": ["active", "closed", "archived"] },
        "summary": { "type": "string" }
      }
    },
    "branch_id": { "type": "string", "default": "main" },
    "section_heading": { "type": "string" },
    "nodes": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "node_type", "content"],
        "properties": {
          "id": { "type": "string" },
          "node_type": { "type": "string" },
          "event_time": { "type": "string" },
          "entities": { "type": "array", "items": { "type": "string" } },
          "sources": { "type": "array", "items": { "type": "string" } },
          "is_folded": { "type": "boolean", "default": false },
          "content": { "type": "string" },
          "causes": { "type": "array", "items": { "type": "string" } },
          "supports": { "type": "array", "items": { "type": "string" } },
          "depends_on": { "type": "array", "items": { "type": "string" } },
          "links": { "type": "array", "items": { "type": "string" } },
          "falsifies": { "type": "array", "items": { "type": "string" } },
          "supersedes": { "type": "array", "items": { "type": "string" } }
        }
      }
    }
  }
}
```

### 1.3 `keystone_invalidate` Schema
```json
{
  "type": "object",
  "required": ["case_id", "target_node_id"],
  "properties": {
    "case_id": { "type": "string" },
    "branch_id": { "type": "string", "default": "main" },
    "target_node_id": { "type": "string" },
    "falsified_by_node_id": { "type": "string" },
    "invalidated_at": { "type": "string" }
  }
}
```

---

## 2. Internal Tauri v2 IPC Commands (`src-tauri` <-> `src`)

All `rel_path` arguments are relative to the active project's Vault root (`cases/<slug>.md`, `sources/<slug>.md`, `principles/<slug>.md`).

| Command | Payload | Behavior |
| :--- | :--- | :--- |
| `snapshot_state` | `{}` | Returns projects, active project file tree (`cases`, `sources`, `principles`), nodes, edges, and scrubber state |
| `switch_project` | `{ project_id: string }` | Switches active project Vault |
| `create_project` | `{ project_id, name, mode, description }` | Creates an isolated `<project_id>/` Vault directory and seed files |
| `open_markdown_file` | `{ rel_path: string }` | Opens target `cases/*.md`, `sources/*.md`, or `principles/*.md` |
| `save_markdown_file` | `{ rel_path: string, content: string }` | Saves Markdown and syncs SQLite + layout in `<5ms` |
| `create_markdown_file`| `{ case_id: string, title: string }` | Creates `cases/<case_id>.md` in active project Vault |
| `create_source_file` | `{ source_id: string, title: string, source_type?: string }` | Creates `sources/<source_id>.md` in active project Vault |
| `extract_source_to_case` | `{ source_path: string, target_case_id: string, excerpt?: string }` | Extracts causal nodes from a source file into `cases/<target_case_id>.md` with `- @source:` citation |
| `set_viewport_dimension` | `{ dimension: '2d' \| '2.5d' \| '3d' }` | Updates viewport dimension state |
| `set_scrubber_timestamp` | `{ timestamp: string \| null }` | Sets historical scrubber timestamp (`null` = `LIVE`) |
| `highlight_entity_thread`| `{ entity_name: string \| null }` | Toggles `@entity` trajectory highlight |
| `set_visual_theme` | `{ theme_id: string }` | Switches world theme (`tva_timeline`, `blueprint_cad`, `outer_wilds_stars`) |
| `set_active_branch` | `{ branch_id: string, compare_with_main: boolean }` | Switches `main` or `what-if/*` branch |
| `submit_cmd_k_dump` | `{ case_id?: string, raw_text: string }` | Parses natural language and weaves structured nodes into `.md` |
| `distill_principle` | `{ title: string, content: string, linked_nodes?: string[] }` | Appends principle to `principles/core-principles.md` with `-> links:` edges |
| `create_what_if_branch` | `{ branch_slug: string, pivot_node_id: string, hypothesis_text: string, decision_text: string }` | Creates counterfactual branch in SQLite |
| `simulate_external_agent_trigger` | `{ agent_name: string, action_kind: string }` | Simulates external MCP write/invalidate/branch event |
| `undo_last_mutation` | `{ mutation_id?: string }` | Restores `previous_markdown` from `mutation_log` |

---

## 3. Core SQL Query & Propagation Algorithms

### 3.1 Bi-Temporal `as_of_time` Snapshot Query
```sql
SELECT
    id,
    case_id,
    layer,
    node_type,
    event_time,
    recorded_at,
    invalidated_at,
    CASE
        WHEN invalidated_at IS NOT NULL AND invalidated_at <= :scrubber_time THEN 'falsified'
        ELSE 'active'
    END AS historical_status,
    content
FROM nodes
WHERE branch_id = :branch_id
  AND recorded_at <= :scrubber_time
  AND (event_time IS NULL OR event_time <= :scrubber_time);
```

### 3.2 Recursive Downstream `stale` Cascade
```sql
WITH RECURSIVE downstream_chain(node_id, depth, path) AS (
    SELECT :target_id, 0, :target_id
    UNION ALL
    SELECT
        CASE
            WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
            WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
        END AS next_node_id,
        dc.depth + 1,
        dc.path || ' -> ' || (
            CASE
                WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
            END
        )
    FROM edges e
    JOIN downstream_chain dc ON (
        (e.relation IN ('CAUSES', 'SUPPORTS') AND e.source_id = dc.node_id)
        OR (e.relation = 'DEPENDS_ON' AND e.target_id = dc.node_id)
    )
    WHERE e.branch_id = :branch_id
      AND e.polarity = 'positive'
      AND dc.depth < 32
      AND instr(dc.path, CASE WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id ELSE e.source_id END) = 0
)
UPDATE nodes
SET
    status = CASE WHEN id = :target_id THEN 'falsified' ELSE 'stale' END,
    invalidated_at = CASE WHEN id = :target_id THEN :invalidated_at ELSE invalidated_at END
WHERE branch_id = :branch_id
  AND id IN (SELECT DISTINCT node_id FROM downstream_chain);
```
