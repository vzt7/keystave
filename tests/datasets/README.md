# Test Datasets (`tests/datasets/`)

Unified plain-Markdown test and showcase datasets for automated corpus tests, Agentic E2E tests, and local workbench seeding via [`scripts/seed-mock-data.py`](../../scripts/seed-mock-data.py). Nothing here is compiled into shipped binaries or seeded automatically on startup: datasets are materialized on demand into colocated project directories (`<vault>/<dataset_id>/` with `sources/` colocated at the project root and `cases/`, `principles/`, `modes/`, `project.json` inside `<project>/.keystave/`).

```bash
python3 scripts/seed-mock-data.py --list
python3 scripts/seed-mock-data.py --verify-manifest
python3 scripts/seed-mock-data.py --no-register --vault ./demo-projects --only ds-adr-incident,ds-venture-bitemporal
```

## Scenario Matrix

[The manifest](manifest.json) defines the expected counts and unclassified tags. Each `sample.node_id` must have a first citation whose range contains `sample.excerpt`. [Corpus checks](../../crates/keystave-core/tests/datasets_corpus.rs) cover these excerpts, all source ranges, graph endpoints and dated transitions. The four multi-case showcases each have all eight semantic classes, live cross-case dependencies and one unextracted follow-up note for manual practice.

| Dataset ID | Mode ([schema](../../docs/standards/schemas-and-modes.md)) | Scenario & Edge Cases Covered |
| :--- | :--- | :--- |
| `ds-schema-v2-classes` | universal_core | Canonical Schema v2 benchmark: all 8 fixed semantic classes (`evidence`, `claim`, `question`, `option`, `decision`, `outcome`, `goal`, `principle`), `maturity` (`draft`, `working`, `settled`), `@[New York]` spaced entity, and fenced code block / GFM task-list isolation |
| `ds-universal-custom` | universal_core | Chinese semantic tags + undeclared custom `[自定义词]` surfaced in `unclassified_kinds` (`[睡眠梦境]`, `[作息方案]`, `[养生铁律]`), multi-format section heading date inheritance (`YYYY年M月D日`, `YYYY/MM/DD`, `YYYY.MM`), undated observations |
| `ds-adr-incident` | adr_architect | Outage metrics & flamegraph citations, falsified Redis hypothesis, downstream `stale` workaround, mid-chain `(revalidated @2026-09-12)` firewall protecting downstream milestone `#d-402`, plus unextracted `sources/2026-09-11-oncall-transcript.md` for Agentic E2E |
| `ds-venture-bitemporal` | venture_decision | Deal memo with backfilled `(recorded @2026-05-20)` vs `@2026-02-10` event time (`as_of_time` time-travel visibility gap) and `! supersedes:` strategy replacement |
| `ds-research-forensics` | research_inquiry | Patent prior-art forensics across two cases with `#Lstart-Lend` citations and cross-case `<- depends_on:` reverse `stale` cascade |
| `ds-knowledge-dialectic` | knowledge_inquiry | Epistemology reading notes, mixed CJK/ASCII FTS5 trigram recall (`FTS5`, `波普尔`, `贝叶斯`), distilled principle, plus zero-entry `principles/open-questions.md` (`principle_docs` hash tracking) |
| `ds-mode-compat-edges` | clinical_trial | Custom project-bundled `modes/clinical_trial.yml` (`schema: 1`, `extends: decision_os`), cross-mode Chinese tags, and legacy frontmatter `mode:` lossless preservation |
| `proj-atlas-growth` | venture_decision | SaaS pricing reset, channel audit (falsified click-fraud hypothesis), onboarding funnel, enterprise pilot, churn postmortem, partner integration |
| `proj-supply-chain` | supply_ops | Bundled extension of venture_decision. Dual sourcing, chip stockpile counterfactual, factory quality incident with `stale` cascade, logistics reroute, tariff compliance |
| `proj-mobile-platform` | adr_architect | ADR-101..105: state management, offline sync, crash budget, package slimming, release train |
| `proj-orion-lore` | narrative_engine | Narrative bible: canon, folded Layer-3 drafts, foreshadowing, payoff, continuity corrections |
| `proj-stress-mesh` | decision_os | 120-node / 135-edge chain from January 2026 to January 2027 with a multi-hop `stale` cascade for layout and timeline scrubber passes |

## Layout of a Dataset Project

```text
<dataset_id>/
├── project.json          # copied to <project>/.keystave/project.json (project_id / name / mode / description)
├── modes/*.yml           # optional custom ModeSchema files copied into <project>/.keystave/modes/
├── cases/*.md            # Tier 2 — structured bi-temporal nodes (rendered on the canvas)
├── sources/*.md          # Tier 1 — free-form notes & transcripts, cited with `@source:` or extracted by agents
└── principles/*.md       # Tier 3 — cross-case principles linked from cases
```

Notes:

- `what-if/*` branches persist incrementally in `<project_dir>/.keystave/what-if/<slug>.md` and replay into SQLite without overwriting mainline `.md` files (`AGENTS.md` §1.15); they are exercised dynamically in [`agentic_mcp_e2e.rs`](../../crates/ks/tests/agentic_mcp_e2e.rs) and [`deterministic.test.ts`](../agentic-e2e/deterministic.test.ts) rather than committed as static dataset fixtures.
- For synthetic multi-thousand-node canvas benchmarks (`stress-1k`, `stress-3k`, `stress-10k`), use [`scripts/gen-stress-project.py`](../../scripts/gen-stress-project.py).
