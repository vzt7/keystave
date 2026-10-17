# `docs/` Subsystem Index

Global rules and task routing live in [`AGENTS.md`](../AGENTS.md). Static visual design tokens live in [`DESIGN.md`](../DESIGN.md).

## Four Universal Subsystems

```text
docs/
├── architecture/                     # Universal Subsystem 1: Architecture, Storage & Protocols
│   ├── overview.md                   #   Module topology, dependency walls, core data flow
│   ├── storage-and-schema.md         #   Disk layout, data/AST grammar, SQLite DDL, sync & undo
│   └── protocols-and-ipc.md          #   External MCP schemas, internal Tauri IPC, SQL query algorithms
├── design/                           # Universal Subsystem 2: Motion & Styling Supplement (extends DESIGN.md)
│   └── motion-and-interactions.md    #   Easing tokens, tab sliders, 0fr->1fr collapse, portals, hover pills, springs
├── modules/                          # Universal Subsystem 3: Project-Specific Feature Modules (parallel extension slot)
│   ├── spatial-workbench.md          #   Desktop 5-domain layout, 2D/2.5D/3D canvas, right drawer & agent panel
│   └── domain-modes.md               #   5-layer DAG mapping & .keystone/modes/*.yml schemas
└── engineering/                      # Universal Subsystem 4: Quality Gates & Troubleshooting Playbook
    ├── verification-gates.md         #   Pre-commit commands, test suites, performance budgets
    └── pitfalls-playbook.md          #   Recurring engineering pitfalls (`[PIT-XX] Cause -> Fix`)
```
