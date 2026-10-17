# `docs/` Subsystem Index

Global rules and task routing live in [`AGENTS.md`](../AGENTS.md). Visual design tokens live in [`DESIGN.md`](../DESIGN.md).

## Files

| File | Scope |
| :--- | :--- |
| [`blueprint.md`](blueprint.md) | System architecture, 3-tier funnel (`sources` -> `cases` -> `principles`), crate/package boundaries |
| [`storage-and-ast.md`](storage-and-ast.md) | Multi-project Vault layout, Markdown AST syntax, SQLite DDL (8 tables), `<5ms` sync & undo |
| [`mcp-and-context.md`](mcp-and-context.md) | 5 MCP tools JSON schemas, bi-temporal `as_of_time` query, recursive CTE `stale` cascade |
| [`mode-schemas.md`](mode-schemas.md) | 5-layer Property DAG mapping and built-in mode YAML schemas (`decision_os`, `narrative_engine`, `adr_architect`) |
| [`gui-workbench.md`](gui-workbench.md) | Desktop layout, 3-tab sidebar, 2D/2.5D/3D canvas rules, right drawer & agent panel, Tauri IPC table |
| [`ui-motion-and-styling.md`](ui-motion-and-styling.md) | Supplement to `DESIGN.md`: easing curves, tab sliders, `0fr->1fr` collapse, custom select portal, hover pills, log-zoom spring |
| [`pitfalls-and-lessons.md`](pitfalls-and-lessons.md) | Permanent regression test gates + 10 recurring engineering pitfalls and standard fixes |
