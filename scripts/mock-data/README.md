# Mock data fixtures

Plain Markdown fixtures for [`scripts/seed-mock-data.py`](../seed-mock-data.py). Nothing here is
compiled into the app: the script copies a project directory into
`<vault>/.keystave/projects/<project_id>/` and the workbench indexes it on first open.

```bash
python3 scripts/seed-mock-data.py --list
python3 scripts/seed-mock-data.py --vault ./demo-vault
```

| Project | Mode | Content |
| :--- | :--- | :--- |
| `proj-atlas-growth` | `decision_os` | Pricing reset, channel audit (a falsified click-fraud hypothesis), onboarding funnel, enterprise pilot, churn postmortem, partner integration |
| `proj-supply-chain` | `decision_os` | Dual sourcing, chip stockpile counterfactual, factory quality incident with a `stale` cascade, logistics reroute, tariff compliance |
| `proj-mobile-platform` | `adr_architect` | ADR-101..105: state management, offline sync, crash budget, package slimming, release train |
| `proj-orion-lore` | `narrative_engine` | Narrative bible: canon, foreshadowing, payoff and continuity corrections |
| `proj-stress-mesh` | `decision_os` | Generated 120-node / 135-edge chain spread across 2026 with a real `stale` cascade, for layout, FPS and scrubber passes |

## Layout of a fixture project

```text
<project_id>/
├── project.json          # copied to <project>/.keystave/project.json (id / name / mode / description)
├── cases/*.md            # Tier 2 — structured bi-temporal nodes (rendered on the canvas)
├── sources/*.md          # Tier 1 — free-form notes, cited with `@source:` (one long line each for
│                         #          horizontal-scroll / gutter checks)
└── principles/*.md       # Tier 3 — cross-case principles linked from the cases
```

The fixtures keep the canonical AST written by `keystave-core` itself, including bi-temporal
modifiers such as `(folded, falsified @2026-01-22)`, `(recorded @2026-01-31)` and cascaded
`(stale)` markers, so the seeded graph reproduces falsified/stale statuses without replaying
mutations.

Notes:

- `what-if/*` branches live only in SQLite, so they are **not** part of the fixtures — use the UI
  (`#layout-*` / branch selector) or the MCP `keystave_branch_what_if` tool if you need branch data.
- `Vault::init` writes only a tutorial case (`cases/getting-started.md`) into the primary root, and
  nothing into these projects; a fresh mock project contains only the fixture content above.
- For large-scale canvas performance benchmarks (`stress-1k`, `stress-3k`, `stress-10k`), use
  [`scripts/gen-stress-project.py`](../gen-stress-project.py), which generates deterministic stress
  projects directly into `<vault>/.keystave/projects/<project_id>/` without committing them:
  ```bash
  python3 scripts/gen-stress-project.py --vault ./demo-vault --preset stress-3k --force
  python3 scripts/gen-stress-project.py --self-check
  ```
