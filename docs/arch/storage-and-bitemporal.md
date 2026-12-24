# Three-Tier Storage & Bi-Temporal Graph Architecture

- **Entry points**: `crates/keystave-core/src/{vault,graph}/`, `crates/keystave-core/src/{vault,graph,layout,router,semantic,watcher,format_versions}.rs`, [`scripts/seed-mock-data.py`](../../scripts/seed-mock-data.py), `tests/datasets/`
- **Tests**: [`m1_acceptance.rs`](../../crates/keystave-core/tests/m1_acceptance.rs), [`m2_acceptance.rs`](../../crates/keystave-core/tests/m2_acceptance.rs), [`datasets_corpus.rs`](../../crates/keystave-core/tests/datasets_corpus.rs), [`external_edits.rs`](../../crates/keystave-core/tests/external_edits.rs), [`recall_hybrid.rs`](../../crates/keystave-core/tests/recall_hybrid.rs), [`semantic_recall.rs`](../../crates/keystave-core/tests/semantic_recall.rs), [`semantic_sources.rs`](../../crates/keystave-core/tests/semantic_sources.rs), [`upsert_guards.rs`](../../crates/keystave-core/tests/upsert_guards.rs), [`write_dates.rs`](../../crates/keystave-core/tests/write_dates.rs)
- **Write and recovery tests** — [node IDs](../../crates/keystave-core/tests/node_identity.rs), [partial failures](../../crates/keystave-core/tests/write_atomicity.rs), [undo](../../crates/keystave-core/tests/undo_conflicts.rs), [mode changes](../../crates/keystave-core/tests/mode_transactions.rs), [rebuild](../../crates/keystave-core/tests/rebuild_history.rs), [editor history](../../crates/keystave-renderer/tests/document_history.rs) and [journal recovery](../../crates/keystave-core/src/vault/batch.rs).
- **Related**: Markdown AST, mode & theme schemas: [`schemas-and-modes.md`](../standards/schemas-and-modes.md); IPC & MCP write contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); timeline & `what-if/*` UI: [`timeline-and-what-if.md`](../modules/timeline-and-what-if.md)

## 1. Colocated Multi-Project Vault Layout

Keystave uses a **colocated folder model** (`One Project = One Explicit User Directory`): `~/.keystave/` (`$KEYSTAVE_HOME`) holds only global registry, secrets, and preferences—never user notes or default vaults.

```text
~/.keystave/                         # Global app home ($KEYSTAVE_HOME, Unix 0700) — zero project data
├── projects.json                    # Registered projects (project_id, path, name, mode, description)
├── tray-config.json                 # MCP project scope, active project, tray display settings (0600)
├── plugins.json                     # Global plugin flags, settings & KV (plugin_storage.rs)
├── plugins.json.lock                # Cross-process lock for global plugin state merges
├── config.toml                      # Non-secret global preferences: router routing & api_key_env, permissions, default_theme (0600)
├── secrets.enc                      # AES-256-GCM host secrets (BYOK keys, embedding_api_key & MCP HTTP bearer token; master key in macOS Keychain / Windows DPAPI / Linux Secret Service; 0600 secrets.toml fallback when no OS keyring is available; legacy config.toml keys auto-migrate & scrub)
├── modes/*.yml                      # Global user mode library (schemas-and-modes.md §2)
└── themes/*.yml                     # Global custom canvas themes (schemas-and-modes.md §3)

<project_dir>/                       # Explicit user project folder (any local directory, Obsidian vault, or Git repo)
├── <any nested folder>/*.{md,markdown,txt}   # Tier 1 (`sources/`): free-form notes & transcripts in place (zero copy)
└── .keystave/                       # Project-local Keystave metadata & causal layer
    ├── .gitignore                   # Managed block ignoring graph.sqlite*, vectors.sqlite*, source-vectors.sqlite*, *.lock, config.toml, secrets.*, agent-sessions/, plugin-state.json; cases/principles/what-if/modes/themes/project.json stay committable
    ├── project.json                 # ProjectSummary (project_id, name, mode, description, format version)
    ├── config.toml                  # Non-secret per-project BYOK routing overrides
    ├── graph.sqlite                 # Derived graph, FTS5 and branch projections plus local history and commit marker
    ├── vectors.sqlite               # Optional derived graph semantic vector cache (WAL, L2-normalized f16 blobs keyed by node_id/branch_id/text_hash plus provider/normalized endpoint/model identity; created only when ext.semantic-recall is enabled, rebuildable)
    ├── source-vectors.sqlite        # Optional project opt-in source chunk cache (WAL, path and one-based line ranges plus text_hash and provider/normalized endpoint/model identity; rebuildable and independent from graph vectors)
    ├── source-vectors.sqlite.lock   # Derived cross-process advisory lock for source sync
    ├── cases/*.md                   # Tier 2 (`cases/`): structured bi-temporal causal nodes rendered on the canvas
    ├── organizer-queue.json         # Local organizer queue and per-source fingerprints, excluded from Git
    ├── principles/*.md              # Tier 3 (`principles/`): cross-case principles, lore, or guidelines
    ├── what-if/*.md                 # Counterfactual what-if/<slug> incremental delta files (parent: main), replayed into SQLite
    ├── agent-sessions/              # Built-in assistant conversations (<percent-encoded branch>/<conversation>.jsonl)
    ├── modes/*.yml                  # Built-in & custom domain modes
    └── themes/*.yml                 # Optional project-local canvas themes
```

- **Project identity and discovery.** [Core project registry](../../crates/keystave-core/src/projects.rs) owns registration, relocation, selection and atomic replacement of `projects.json`. The CLI, MCP and desktop share the same metadata resolver. An initialized directory has `.keystave/project.json`, `.keystave/graph.sqlite` or a `.keystave/cases/` directory. A standalone user mode library does not qualify. [Registry tests](../../crates/keystave-core/tests/project_registry.rs) cover copied IDs, missing paths, metadata preservation and selection.
- **Starter content & Git coexistence**: `Vault::init` creates `.keystave/` metadata, `.keystave/.gitignore`, and `principles/core-principles.md`, adding a starter case dated today only when no cases or source notes exist. Keystave never creates or edits `<project_dir>/.gitignore` or `.git/info/exclude`.
- **Gitignore-aware `sources/` discovery & mutations**: [`scan_source_tree`](../../crates/keystave-core/src/vault/paths.rs) respects `.gitignore` and skips hidden entries plus directories named `node_modules`, `target` or `dist` at any depth below the project root. The [archive import](../../tests/project-e2e/scale.mjs) checks the resulting inventory against the exact set of expected paths. Source moves follow §3. Trash accepts source files and directories only, using OS Trash or the headless test directory. Imports stage entries on the destination volume and reject duplicate names and recursive copies before publishing. A failed publish rolls back earlier entries and preserves concurrent outside edits.
- **Assistant conversations (`agent_sessions.rs`)**: Local app state only—never indexed into `graph.sqlite`, ignored by `keystave rebuild`, and stored atomically as per-branch JSONL files.
- **Forward format guard (`format_versions.rs`)**: Opening a project with a newer `project.json`, `config.toml`, mode, or SQLite schema version switches it to `read_only_newer_format: true` so older app versions never overwrite newer files.
- Project relocation preserves the registry ID. A queued write still belongs to the [canonical directory captured at its origin](../standards/ipc-and-mcp-contracts.md#project-write-isolation). Session and plugin workers receive that verified path.
- **Logical `rel_path` & internal `project_id`**: Projects receive stable internal IDs while UI always shows human names ([PIT-05](../lessons/pitfalls.md)). IPC paths use logical prefixes (`sources/...`, `cases/<slug>.md`, `principles/<slug>.md`, `what-if/<slug>.md`) and reject `..` traversal or `.keystave` access under `sources/`.
- **Optional source chunk vectors**: The project-local `<project_dir>/.keystave/plugin-state.json` setting `ext.semantic-recall.indexSources` defaults to `false` and may request `.keystave/source-vectors.sqlite`. The request becomes effective only after an explicit first-use confirmation. That host-only consent marker is keyed by the canonical project root in global `~/.keystave/plugins.json`, so a crafted project plugin-state file cannot enable source transmission by itself. Each row stores a deterministic chunk identity, logical `rel_path`, one-based inclusive `line_start` and `line_end`, content hash, and embedding identity.
  Source text stays in the Markdown or text file and is reread through the document API when a citation is displayed. Search verifies the stored chunk hash against the current file before returning a citation, so watcher lag cannot expose stale line ranges.
  Source syncs are serialized in-process and across processes by `.keystave/source-vectors.sqlite.lock` across scan, embedding, write and prune. Consent merges use the host-global `plugins.json.lock` so simultaneous first-use confirmations preserve each project marker. The source cache is rebuilt independently and never changes graph-node vectors. Turning the opt-in off stops source sync and search while leaving the ignored derived file available for a later re-enable.

## 2. SQLite Schema Contract (`.keystave/graph.sqlite`)

Authoritative DDL lives in [`crates/keystave-core/src/graph/schema.rs`](../../crates/keystave-core/src/graph/schema.rs) (`PRAGMA user_version = 1`; older or incompatible derived tables rebuild from Markdown, newer formats open read-only using an in-memory graph). `GraphDb::open_read_only` uses `PRAGMA query_only = ON` for concurrent WAL reads.

| Table | Primary Key | Key Columns & Constraints |
| :--- | :--- | :--- |
| `cases` | `case_id` | `title`, `file_path UNIQUE`, `content_hash` (BLAKE3), `track`, `tags_json`, `status`, `summary` |
| `nodes` | `(id, branch_id)` | `case_id`, `sources_json`, `kind`, `class`, `maturity` (`draft`/`working`/`settled`), `rank`, `mesh_shape`, `event_time`, `recorded_at`, `invalidated_at`, `revalidated_at`, `status` (`active`/`falsified`/`stale`), `is_folded`, `is_branch_step` (false for main and inherited nodes), `content`, `section_heading`, `line_number`, `layout_x/y/z` |
| `edges` | `(source_id, target_id, relation, branch_id)` | `polarity` (`positive`/`negative`), `relation` (`CAUSES`/`SUPPORTS`/`DEPENDS_ON`/`LINKS`/`FALSIFIES`/`SUPERSEDES`) |
| `node_entities` | `(node_id, branch_id, entity_name)` | `case_id`, `event_time` (indexed by entity + branch + time) |
| `nodes_fts` | Virtual `fts5` | `trigram` index over `case_id`, `kind`, `class`, `entities`, `tags`, `case_title`, `case_summary`, `content` (CJK / substring / identifier recall) |
| `nodes_fts_words` | Virtual `fts5` | `porter unicode61` index over the same columns for English stemming & BM25 ranking (upgraded in place alongside `nodes_fts` without dropping `mutation_log`) |
| `principles` | `id` | `principles_set`, `file_path`, `content_hash`, `kind`, `class` (`principle`), `title`, `tags_json`, `derived_from_json`, `content`, `line_number` |
| `principle_docs` | `file_path` | `principles_set`, `content_hash` (tracks empty principle files so `sync_all` stays a no-op, [PIT-38](../lessons/pitfalls.md)) |
| `branches` | `branch_id` | `parent_branch_id`, `case_id`, `pivot_node_id`, `title`, `hypothesis`, `generation_id`, `projection_hash` for `main` and each `what-if/<slug>` |
| `mutation_log` | `mutation_id` | `case_id`, `file_path`, `source_channel`, `summary`, `previous_markdown`, `files_snapshot_json`, `after_hash`, `what_if_snapshot_json`, `canvas_target_json`, `undone` |
| `file_commit` | `id = 1` | Last file batch token, initialized on the first write and committed with the index and history |
| `project_revision` | `id = 1` | `generation` and the latest generation affecting `graph` and `files` |

The graph is derived. **History and the recovery marker are local state**. `Vault::rebuild` and automatic schema repair replace only derived tables in a transaction on the existing connection. Readers can continue to use the WAL. Replay errors, incompatible history and newer versions stop replacement. Deleting the database by hand loses history, which Markdown cannot reconstruct.

## 3. Sync, Watcher & Byte-Exact Undo Protocol

1. **Checked writes.** [Vault batches](../../crates/keystave-core/src/vault/batch.rs) serialize cooperating processes with a project-local `.keystave/write.lock` and use one SQLite write transaction. Nested graph operations use savepoints. The AST preserves frontmatter order, inline tokens and prose. A full upsert that omits even one existing relation and target pair requires `allow_replace_edges`. Interactive edits merge changes into the checked before-image ([PIT-34](../lessons/pitfalls.md)). Mainline ID ownership is checked during writes and replay ([schema rules](../standards/schemas-and-modes.md#11-casesmd-syntax)).
2. **Recovery.** Before each replacement or deletion Core saves the original bytes or explicit absence, intended content digests and commit tokens in the private `.keystave/.backup/pending-write.json` journal. It checks current bytes before replacement and checks final versions before committing. Failure rolls back SQLite and restores the files. On reopen a matching commit token means cleanup only. Otherwise recovery verifies all targets before restoring any. An unknown revision, damaged journal or divergent file stops recovery and keeps the journal for investigation. External editors do not acquire the project lock.
3. **External edits.** `VaultWatcher` watches the active project and re-aims on project switch. `Vault::sync_all` compares BLAKE3 content hashes, imports changed documents and forgets deleted ones. It runs on indexed file events, project switches, the 30-second safety scan, single-project MCP calls, CLI startup and cache recreation.
4. **History.** Each recorded edit gets a unique mutation ID. `files_snapshot_json` distinguishes an absent file from an empty one. `after_hash` stores a single file's BLAKE3 digest or `absent`. Multiple files use a versioned digest over the ordered paths, presence flags and content hashes. Editor saves with identical bytes leave history alone. A source creation checks for absence under the same lock. Even an empty or byte-identical file blocks creation without adding history.
   - [MCP write targets](../standards/ipc-and-mcp-contracts.md#4-mcp-tools) live in a nullable, additive history column. The same write transaction records the IDs after allocation or remapping. These fields are independent of undo snapshots. [Migration and rebuild tests](../../crates/keystave-core/tests/rebuild_history.rs) verify that pre-existing entries retain their original undo data without inferred targets.
5. **Undo.** An omitted ID selects the latest pending entry. An explicit ID must match a pending entry exactly. [Undo](../../crates/keystave-core/src/vault/undo.rs) checks all later pending entries in log insertion order. Any shared target blocks undo even when its bytes match again. For missing files, [alias detection](../../crates/keystave-core/tests/undo_conflicts.rs) compares the canonical existing parent and remaining components using the directory’s case sensitivity. Unrelated and already undone edits do not block it. Divergent files and unverifiable legacy hashes such as length-only records leave the files and entry untouched. The checks, byte restoration, removal of files created by the entry, re-indexing and marking the entry undone share one write batch.

6. **Source moves.** [The journal](../../crates/keystave-core/src/vault/source_move.rs) records both paths, entry type and a digest of the entire tree, including attachments and empty directories. One move rewrites parsed citations in cases and sandboxes. Its history uses a `{source_move, files}` object in `files_snapshot_json` even if no document cited it. Undo checks both endpoints, descendants, document versions and newly citing documents before reversing the rename. Old citation-only moves require a manual move back.
7. **Sandbox undo.** From a sandbox the entire write set must belong to its own branch file. Switch to main for project-wide history.

**Project revisions.** A changed outer [index transaction](../../crates/keystave-core/src/vault/sync.rs) advances the project generation once, including nested writes, branch replay and rebuild. Failures roll back the counter with the data. No-op sync and layout coordinate writes leave it unchanged. Saving a source note advances files and history, while clearing history affects only the generation. [Revision tests](../../crates/keystave-core/tests/project_revision.rs) cover upgrade, rollback, rebuild and read-only observers.

**Branch identity.** [The branch file](../standards/schemas-and-modes.md#13-what-if-branches) identifies both its name and its generation. [Sync and rebuild](../../crates/keystave-core/tests/what_if_sync.rs) reject mismatched or duplicate declarations before replacing projections. See [preview and promotion](../modules/timeline-and-what-if.md#4-what-if-dock--scenario-canvas-encoding) for how inherited nodes and branch steps are distinguished.

**Branch reuse.** [Branch sync](../../crates/keystave-core/src/graph/what_if.rs) stores the resolved classification and visual mode fingerprint on `main`. Each branch combines it with its Markdown digest and the parent case digest including cross-case status changes. Missing or changed fingerprints trigger replay. Deleting a file drops that branch. On an unchanged project, even after reopening, [repeated sync and MCP reads](../../crates/keystave-core/tests/what_if_sync.rs) add zero SQLite row changes. [Promotion](../modules/timeline-and-what-if.md#4-what-if-dock--scenario-canvas-encoding) checks current mainline ownership independently of this cache.

The M1 latency gate measures three genuine single-file edits without concurrent fixture flushes from the other M1 tests. The fastest sync must stay below 5 ms and recall over 1,000 nodes below 3 ms. A separate two-connection test exercises concurrent ID allocation and undo ordering.

The M2 layout gate times ten warmed `Vault::compute_layout` calls that include what-if branches and skip coordinate writes. The fastest must stay below 3 ms for at least 500 nodes. Other M2 fixtures run outside the timing window, and each previous scene is dropped after the timer stops.

### 3.1 Automatic organization

[Local grants](../../apps/desktop/src-tauri/src/organizer_queue.rs) belong to the host settings directory. Each grant is keyed by canonical project root and ID, holds the chosen folder and a provider fingerprint, and authenticates the local progress file against replacement. The project sidecar contains paths, file metadata, content digests, leases, review messages and managed-node fingerprints. A review can contain private information. The sidecar is ignored by new project Git rules. A missing or mismatched checkpoint under an existing grant requires renewed consent. The grant stores no source text or credentials.

The [organizer](../../crates/keystave-core/src/vault/organizer.rs) writes only `cases/organized-notes.md` on main. An existing file needs the matching case ID and the `keystave-organizer-v1` tag. The host supplies the source and its previous checkpoint separately from model output. Source notes and other cases are read-only to this operation. See the [assistant](../modules/assistant.md) for authorization.

- The context includes owned nodes, their prior targets, manual citations, recall results and recent organized notes. New proposal keys are local aliases. Core assigns fresh IDs, resolves references in both directions and permits positive relations only. Exact matches by kind and content in the context can reuse an ID. A match owned by another document goes to review without changing its text, references or edges.
- One write batch verifies source bytes, one-based nonblank line ranges and the previous case. It writes the proposed nodes with host-built citations and one undo entry, then rechecks the source. An unchanged proposal creates no mutation. Core validates the location and the bytes of a citation. The meaning of a proposed claim or link still needs human judgment.
- A checkpoint identifies each managed node by ID and a digest of the parsed node, including its edges and anchor. Moving the node within the same section does not change this digest. A source rename may change the path when its old path is absent and either the source bytes match or the desktop already rewrote the citation. Missing checkpoints for existing extractions, undo and manual changes that break these checks hold the affected source for review.
- An omitted prior node keeps its content and citation and is flagged for review. Its old line range may have moved or disappeared. Organization never deletes or falsifies knowledge. [Reconciliation tests](../../crates/keystave-core/tests/organizer.rs) exercise source moves, concurrent edits, duplicate proposals and undo.

## 4. Bi-Temporal Queries & Non-Destructive `stale` Cascade

1. **Historical queries.** [Core history](../../crates/keystave-core/src/graph/history.rs) supplies both recall and scene layouts. [Shared slices](../../tests/history-slices.json) exercise both Rust and TypeScript.
   - Compare the calendar day as written (`YYYY-MM-DD`), including the entire selected day. Ignore clock time and keep the original date even when an offset crosses midnight in UTC. Both `recorded_at` and any `event_time` must be on or before that day. The undated epoch sentinel places no lower bound on visibility.
   - Historical nodes start `active`. A dated `invalidated_at` takes precedence as `falsified` from that day. Incoming positive dependencies can make a visible node `stale` until its revalidation day. An undated revalidation blocks incoming propagation throughout. Folded nodes and nodes in other cases can carry the cascade. Live views use indexed status.
   - The available metadata limits replay. Historical views use current text and edges and cannot reconstruct overwritten or missing dates. Rewriting a node keeps its first record date.
   - Keystave writes stamp `recorded_at` via `keystave_core::resolve_recorded_at` ([`schemas-and-modes.md` §1.1](../standards/schemas-and-modes.md#11-casesmd-syntax)), keeping backfilled nodes (`recorded_at > event_time`) hidden before the day the vault learned them ([PIT-36](../lessons/pitfalls.md)).
2. **Downstream `stale` cascade & `revalidated` firewall**:
   - Traverses positive edges downstream from `:target_id` with cycle detection (`source_id -> target_id` for `CAUSES`/`SUPPORTS`; `target_id -> source_id` for `DEPENDS_ON`).
   - Marks `:target_id` `falsified` (`invalidated_at` defaulting to `keystave_core::local_today()`, [PIT-35](../lessons/pitfalls.md)), marks visited positive dependents `stale`, and clears prior `revalidated_at` on newly impacted nodes.
   - During sync/rebuild, reverting or deleting a `falsified` root clears downstream `stale` status (including across cases), while any active node carrying `revalidated_at` halts further downstream `stale` propagation.
