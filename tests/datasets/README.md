# Test Datasets (`tests/datasets/`)

Unified plain-Markdown test and showcase datasets for automated corpus tests, Agentic E2E tests, and local workbench seeding via [`scripts/seed-mock-data.py`](../../scripts/seed-mock-data.py). Nothing here is compiled into shipped binaries or seeded automatically on startup: datasets are materialized on demand into colocated project directories (`<vault>/<dataset_id>/` with `sources/` colocated at the project root and `cases/`, `principles/`, `modes/`, `project.json` inside `<project>/.keystave/`).

```bash
python3 scripts/seed-mock-data.py --list
python3 scripts/seed-mock-data.py --verify-manifest
python3 scripts/seed-mock-data.py --no-register --vault ./demo-projects --only ds-adr-incident,ds-venture-bitemporal
```

Use a **parent folder outside any project**. A project scans its entire source tree. The standalone seeder can register projects in the current home, including replacing paths with matching IDs. Use `--no-register` for fixtures. Reserve `--force` and `--as-primary` for disposable paths since they can replace existing files.

## Replaying the desktop import

Run these commands from the repository root with Rust, Python 3, Node.js 24+ and pnpm installed.

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install --only-shell chromium   # once, add --with-deps on Linux
pnpm test:projects                                   # 16 templates + archive + 1K canvas
pnpm test:projects:medium --keep                     # seeded 120-node / 135-edge 2D + 3D probe with orbit screenshots
pnpm exec playwright install chromium               # full browser for the optional hardware run
pnpm test:projects:webgl                             # hardware WebGL2, 1K / 3K / 10K, two wires per node
node tests/project-e2e/webgl.mjs --drawer-open       # repeat the pinned document drawer scenarios only
node tests/project-e2e/webgl.mjs --lifecycle         # same build, automatic layouts, branch idle and project switches
pnpm test:projects --stress                          # also 1K and dense 3K in the browser
KS_PERF_HARD_BUDGET=1 pnpm test:projects --stress    # enforce dense 3K interaction P95 <= 16.6ms
pnpm test:projects:scale                             # Rust host smoke for all five large scales
pnpm test:projects:scale --keep                      # retain the five large projects for manual use
pnpm test:projects --keep                            # fresh data and report, both retained
pnpm projects:open                                   # latest successful retained batch, Atlas
pnpm projects:open proj-supply-chain                 # or choose another folder from the table
pnpm projects:open bookshop                          # notes imported without a graph
pnpm projects:open proj-stress-30k --scale           # open a retained 30K host project
```

The [runner](../project-e2e/run.mjs) creates new directories and sets a private `KEYSTAVE_HOME` with an empty registry. [Playwright](../project-e2e/workbench.mjs) serves the built desktop assets in memory and forwards the UI's IPC payloads and known revisions over pipes to the [Rust bridge](../../apps/desktop/src-tauri/examples/agent_ipc_stdio.rs). The OS directory picker returns the selected fixture path. Model setup, app updates, external applications, plugin persistence and chat history use offline stand-ins. No API keys or listening ports are needed.

The [scenarios](../project-e2e/scenarios.mjs) start at first launch and import [three bookshop notes](../project-e2e/notes) in a nested tree. They choose Knowledge Inquiry, check that no starter case appears, edit a note through CodeMirror, and check the bytes including frontmatter. For every manifest entry they mount the existing folder via the project dialog, check the mode and statistics, compare explorer and scope counts, verify rendered nodes, edges and foreground pixels, and follow the sample citation from the chronicle to the highlighted excerpt and back. Project fixtures also exercise entity filtering. A new browser context and Rust process verify registry persistence, search, switching and the saved edit.

Each run prints an offline HTML gallery and JSON results path. Failures record the scenario, recent commands, completed scenarios and a screenshot when the page is available. Ordinary runs leave reports under `target/project-e2e/` and remove their temporary projects. On import failure, Linux CI tries to retain just the failure JSON and screenshot for two days. The test result stands even if the upload fails. Chromium uses the 2D fallback at 1440 × 900 for deterministic checks. Use the desktop for WebGL2, native picker, tray and platform-specific T2 smoke.

`--stress` adds generated 1K and dense 3K projects to the browser walkthrough. The dense 3K fixture has 24K edges. `pnpm test:projects:scale` runs the Rust host smoke for 1K, 3K, dense 3K, 10K and 30K nodes. The largest fixture has 60K edges across 360 case files. The browser runner checks a full snapshot, a four-scroll interaction, scope search for the last case file and a restart. Its HTML table records import and focus times plus frame P50/P95. These are local comparison measurements, while the native WebGL gate remains separate.

`pnpm test:projects:medium --keep` seeds `proj-stress-mesh` into an isolated project before opening it, so folder detection exercises the `existing_project` path instead of importing the raw fixture as notes. It checks the source totals (120 case nodes and 135 edges), the renderable scene after intentional folded-history filtering (111 nodes and 107 edges), two active edge bundles with four routed members, both 2D and 3D complete-frame counts, and a real 3D orbit. Screenshots and the JSON report stay under `demo-projects/ks-medium-probe-*/report/`; run `pnpm projects:open` only for a retained batch. Set `KS_MEDIUM_WEBGL=1` to run the same probe with Chromium SwiftShader WebGL instead of the deterministic 2D fallback.

The [WebGL2 probe](../project-e2e/webgl.mjs) requires GPU acceleration. It seeds unfolded graphs (seed 42, including three principles in each node total), fits a deterministic document layout at 0.10 zoom, and drives [canvas input](../project-e2e/webglPage.mjs) through actual hit boxes. Each group checks final focus, host path, editor content and visible or deferred line. With the drawer open, the selected text must span the target line and the visible highlight must map to the same line after adding the frontmatter offset. Rapid groups schedule eight clicks 75, 100 or 125 ms apart. A separate race repeats the first destination during snapshot publication. The closed drawer run also checks orbit and wheel zoom.

The probe instruments the production bundle only in the isolated browser. Under `target/project-e2e/` it records screenshots, the bundle hash, hardware, per-draw submission timestamps, input times and final states. It rejects missing nodes, missing wire strips and software fallback. Timing includes main-thread stalls. These are local Chromium observations with the Rust stdio test host, distinct from native WebView presentation and GPU query durations.

The interaction metrics report the number of host file opens, clicks dispatched with an open still in flight, and observed ready targets. When the document drawer is open, readiness requires visible editor selection. With the drawer closed it requires the active file and canvas focus. A later click may supersede an intermediate target. A missing final reading fails the run.

The [lifecycle probe](../project-e2e/webglLifecycle.mjs) records the time from a project open request to a mapped volumetric frame after view transition and pending solve. Coordinates stay automatic. Counts for scene membership and actual submissions are separate because viewport culling remains active. It creates an isolated 10K branch, changes the time slice, waits 4.5 seconds and checks that no scene draws occur for 1.2 seconds. It holds a real Worker result across a view and project switch, then checks two cycles through the three projects for stale publication and retained scene references. The report includes Chromium page task time and collected JS heap, excluding GPU and Worker memory.

With `--keep`, each batch under `demo-projects/ks-projects-*/` contains sibling `projects/`, `ks-home/` and `report/` directories. The [desktop launcher](../project-e2e/open.mjs) pins this home and uses the normal project switcher. Project edits persist. [WebView preferences](../../docs/arch/system-and-host.md#2-host-layout--run-modes) reset when the window is destroyed. Reruns leave prior batches in place. Each report includes the specific `--run` argument for reopening its own batch.

To repeat the initial import manually, make a fresh copy of the bookshop notes outside an existing project, then choose that copy in the new project dialog. Keep the repository originals pristine.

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
| `proj-night-shift` | decision_os | Shift work, study interruptions, portfolio experiments and care commitments across six months |
| `proj-ferry-archive` | research_inquiry | Conflicting oral histories, map evidence, a late bulletin and bounded historical conclusions |
| `proj-study-circle` | knowledge_inquiry | Bilingual recognition versus transfer, delayed recall and paired classroom attendance |
| `proj-courtyard` | universal_core | Shared courtyard renovation, delivery constraints, rainy-day inspection and resident handover |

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
