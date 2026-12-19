# Built-in Assistant & BYOK Runtime

- **Entry points**: `apps/desktop/src-tauri/src/{byok_proxy,agent_sessions,model_catalog}.rs`, `apps/desktop/src-tauri/examples/agent_ipc_stdio.rs`, `apps/desktop/src/pi*.ts`, `apps/desktop/src/workbench/agent/`, `apps/desktop/src/workbench/settings/byok*.ts`, `tests/agentic-e2e/`
- **Tests**: [`deterministic.test.ts`](../../tests/agentic-e2e/deterministic.test.ts) (T1), [`t3Runner.ts`](../../tests/agentic-e2e/t3Runner.ts) (T3), `src/pi*.test.ts`, `workbench/agent/*.test.*`, [`byokSettings.test.tsx`](../../apps/desktop/src/workbench/settings/byokSettings.test.tsx), [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts)
- **Related**: IPC `byok_*`, `agent_session_*` & `agent_tool_call` contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); vault `secrets.enc` & `config.toml` layout: [`storage-and-bitemporal.md` §1](../arch/storage-and-bitemporal.md#1-colocated-multi-project-vault-layout); right drawer & source extraction trigger: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `agent.*` slots: [`plugin-kernel.md`](plugin-kernel.md)

The assistant (`#agent-panel-view`, default stage view under `对话` / `Chat` and docked under `助理` / `Agent` alongside the canvas) treats built-in BYOK / local models and external MCP agents as equal first-class engines connected to the vault strictly through permission-gated tools.

---

## 1. Core Invariants

1. **Tools only, every call gated.** Every model tool call—including plugin `agent.tool` entries—passes `piAgentPermissions.ts` (`beforeToolCall` → `gateToolCall`; undeclared risk defaults to `write`). Settings, themes, API keys, projects, and domain modes are **never** tools.
2. **Recorded, branch-safe writes ([PIT-32, PIT-34](../lessons/pitfalls.md)).** The assistant writes through host tools or checked workbench commands. On `what-if/*`, a turn pins the branch generation before awaiting the model or an approval. [One batch](../standards/ipc-and-mcp-contracts.md#command-specific-checks) allocates IDs, resolves internal edges and records a single undo. Discarding the branch or recreating its name invalidates late writes. Creating or editing mainline documents and extracting a source into a mainline case are refused. [Session tests](../../apps/desktop/src/piAgentPermissions.test.ts) cover inactive conversations and branch changes.
3. **Host-confined secrets.** BYOK keys live only in the host encrypted secret store (`~/.keystave/secrets.enc` / `0600` fallback) or resolve at runtime from a validated host `api_key_env` ([`storage-and-bitemporal.md` §1](../arch/storage-and-bitemporal.md#1-colocated-multi-project-vault-layout)). Snapshots expose only non-secret status (`api_key_set`, availability, storage mode—never any characters of the key); LLM traffic streams exclusively host-side via `byok_proxy_stream`.
4. **Guided setup, dual-track launchpad & confirmation gating.**
   - Fresh installs with no project, no BYOK config, and zero MCP calls auto-open the skippable fullscreen `#ks-first-run-onboarding` (`firstRunOnboarding.ts`), using `probe_agent_environment` to configure Built-in BYOK, External MCP, or Both (never storing secrets in `localStorage`).
   - While BYOK is unconfigured (`isByokReady === false`), `#agent-panel-view` keeps `data-byok-ready="false"` with the composer disabled and renders the flat dual-track `<AgentLaunchpadIsland>` (`data-byok-hijack-view="dual-agent-launchpad"`): local Ollama / LM Studio & inline provider setup alongside External MCP client snippets.
   - Once active, empty-chat onboarding (`agentOnboardingModel.ts`) adapts across `imported_sources` (Phase-1 read-only scan plan → explicit user confirmation → Phase-2 extraction), `empty_kickoff` (mode-tailored interview), and `populated` projects.
   - **No single-click LLM turns**: quick chips, slash selections, and Sidebar History discussion triggers either prefill `#agent-composer-input` or require secondary confirmation via `#agent-quick-confirm-popover` / `#source-extract-confirm-popover` before dispatching a turn.
5. **Untrusted output, faithful turns & session isolation ([PIT-30, PIT-31, PIT-33, PIT-39, PIT-40](../lessons/pitfalls.md)).** Replies render through escaped Markdown (`agentMarkdown.ts`, no images, non-navigating links); `<keystave_context>` cannot be closed by user content; configured models always receive raw user prompts (keyword shortcuts apply only to the keyless offline planner) and surface provider errors directly; every session starts from `systemBaseline()`, replays non-empty thinking, retries transient errors only before streaming begins, and styles `<pi-*>` light elements strictly via CSS.
   - One turn runs at a time per conversation (duplicate triggers preserve the draft without pushing orphan bubbles; the send button switches to Stop to cancel pending approvals and abort the stream). Distinct conversations and branches run concurrently on isolated `Agent` instances while cross-project or cross-branch writes from background sessions are refused.

---

## 2. Panel, Composer & Context Chips

- **Chat Panel (`#agent-panel-view`, `<AgentMenusIsland>`)**: Holds the conversation bar + searchable switcher menu (`#agent-conversation-menu`), compact Chat-mode branch bar (`#agent-branch-bar`), streaming feed (`#agent-chat-feed`), model pill icon (`#agent-model-pill-icon`) & model switcher popover (`#agent-model-switcher-popover`), and composer; external MCP and local write history is consolidated into Left Sidebar History ([`workbench-and-editor.md` §2.2](workbench-and-editor.md#22-ribbon--left-sidebar-ks-ribbon--asideks-sidebar)), whose Discuss action switches the drawer to `agent`, pins the mutation's node, and prefills the composer without firing a turn.
  - Both the composer model pill and the model switcher list render colored brand marks from the unified `@lobehub/icons-static-svg`-synced brand registry (`modelProviderBrand.ts` + `AgentBrandLogo.tsx`, shared with First-Run Onboarding presets and ready hero), resolving **model maker first** (e.g. `anthropic/claude-*` → Anthropic, `qwen2.5:*` → Qwen), then endpoint `base_url` host/port (Ollama, LM Studio, OpenRouter, etc.), then `provider`, falling back to `<Icon name="chip" />` when unrecognized or when BYOK is off.
- **Chat Branch Bar (`#agent-branch-bar`, `<AgentBranchBarIsland>`)**: Sits directly under `.ap-conv-bar`; stays hidden on `main` with zero scenarios, shows quick-switch branch chips on `main` when scenarios exist, and displays active sandbox status, impact pills, Edit Info, Clone, Open Canvas, Promote (impact-preview modal), Discard, and Return to Main controls on `what-if/*`.
- **Composer (`agentComposer.ts`, `<AgentComposerChromeIsland>`)**: Auto-expands smoothly on focus/draft (IME-safe; `Enter`/`/` quick-focuses inside the visible Agent area when no confirm popover is open). `/` offers core workflow skills (`/onboard`, `/extract`, `/whatif`, `/distill`, `/mode`) plus plugin `agent.slashCommand` items (with `/tool` and `/cmd` expansion); `@` pins entities, nodes, or files into `#agent-context-bar` alongside optional live canvas-followed context, while an active `what-if/*` scenario appears as a friendly-titled non-removable clickable branch chip. Selecting any `/` item or starter chip prefills rather than auto-sending.
  - Offscreen sizing syncs explicit font longhands onto a borderless mirror (avoiding empty WebKit `cs.font` under `tabular-nums`), falls back to live overflow when toggling `overflow-y: auto`, and re-fits on width changes via `ResizeObserver`.
- **Custom Mode Co-Creation (`/mode`)**: Guides a short domain interview with no write tools and renders any fenced `keystave-mode` YAML reply into an interactive draft card hydrated with `validate_mode_draft` and `preview_mode_change`, requiring explicit button clicks for `save_mode_to_library` or `apply_mode_to_project`.

---

## 3. Tool Catalog & Permission Gate

Registered in [`piAgentRuntime.ts`](../../apps/desktop/src/piAgentRuntime.ts), [`piHostTools.ts`](../../apps/desktop/src/piHostTools.ts), and [`piUserActions.ts`](../../apps/desktop/src/piUserActions.ts):

| Tool | Risk | Behavior |
| :--- | :--- | :--- |
| `keystave_recall` | `read` | Hybrid BM25/trigram/CJK + bilingual `queries[]` + optional `recall.seedProvider` plugin seeds (including opt-in `ext.semantic-recall` via Ollama or OpenAI-compatible embeddings) + 2-hop graph recall scoped to active branch & scrubber, with zero-hit `vault_hints` fallback. |
| `keystave_overview` / `keystave_list_sources` / `keystave_read_document` | `read` | Project overview + source inventory, `sources/` extraction status, and document Markdown. |
| `keystave_edit_document` | `write` | Exact-text replacement on free-form `sources/*` only. Core checks the full original text again under the write lock and rolls back if logging the edit fails. |
| `keystave_upsert` | `write` | Structured node upsert or raw dump structuring; routes full multi-edge, `@entity`, `@time`, and `@source` metadata to `upsert_what_if_nodes` on `what-if/*`. |
| `keystave_invalidate` | `read` (`write` if `apply: true`) | Stale/falsified audit, or non-destructive falsification when `apply: true`. |
| `keystave_branch_what_if` / `keystave_distill_principle` | `read` (`write` if immediate) | Interactive inline-editable proposal/draft card (title, pivot, `initial_relation`, premise, optional decision), or executes `create_what_if_branch` / `distill_principle`. |
| `keystave_navigate` | `view` | `open_document`, `focus_node`, `set_time_slice`, `highlight_entity`, `switch_branch`, `set_view` (including registered `canvas.view` plugins). |
| `keystave_create_document` / `keystave_extract_source` | `write` | Creates a case or source note only at an unused path on main. Extraction requires a matching mainline session and cites the source passage in the case. |
| `keystave_manage_what_if` / `keystave_undo` | `danger` | `delete_step` / `promote` / `discard` on `what-if/*`; reverts the requested pending entry only if its [file versions match](../arch/storage-and-bitemporal.md#3-sync-watcher--byte-exact-undo-protocol). |
| plugin `agent.tool` | `risk` (`write` default) | Dynamic plugin tool with optional JSON Schema; cannot shadow built-in tools or downgrade built-in risk. |

For read tools the host checks the [snapshot baseline](../standards/ipc-and-mcp-contracts.md#1-tauri-commands). If a read imports an external edit during sync, its result includes the refreshed snapshot domains.

Desktop capture, document creation, principle distillation and scenario creation pin the initiating project and branch. The [desktop adapter](../../apps/desktop/src/workbench/core/writeReceipts.ts) checks the host's result before reporting success, independently of which snapshot is installed. A capture, document or principle card can undo only its own mutation. Document cards show the exact path the host created. A combined card covering multiple writes leaves individual undo actions in History. Scenario cards show the allocated branch and step IDs.

A principle draft locks its fields, source chips and submit action until the write completes. Rejection unlocks the original draft. A successful submission retires it. [Regression tests](../../apps/desktop/src/workbench/agent/agentWriteReceipts.test.tsx) exercise failed writes, missing receipts and out-of-order replies.

**Permission matrix (`[agent] permission` via `set_agent_permission`, default `confirm_risky`)**:
- Phase-one import and batch scans force `read_only` for that turn, including plugin calls. The gate rejects writes even when the configured policy would allow them. Parallel conversations retain their own policy. The confirmed extraction runs as a separate turn with normal permission checks.
- `read_only`: allows `read`/`view`, blocks `write`/`danger`.
- `confirm_writes`: confirms `write` and `danger`.
- `confirm_risky` *(default)*: allows `write`, confirms `danger`.
- `autonomous`: allows all.

Confirmations render an in-feed approval card (`agentConfirm.ts`); declines or aborts return a non-retriable tool refusal so the turn terminates cleanly.

---

## 4. Turn Execution, Compaction, Conversations & BYOK Settings

- **Streaming & rendering (`piLlmStream.ts`, `agentRelay.ts`, `agentRender.ts`)**: Appends `<keystave_context>` (project, branch, time slice, active doc, `canvas_scope` / focused canvas doc, view, entity, selection, graph counts) + permission summary and streams OpenAI `/chat/completions` or Anthropic `/v1/messages` over immediate-return `byok_proxy_stream` + `Channel` ([PIT-48](../lessons/pitfalls.md)), retrying transient errors only before the first token.
  - Before restoring messages or asking for approval, the runtime captures the [write origin](../standards/ipc-and-mcp-contracts.md#project-write-isolation). A delayed write requires the same project, directory and active branch. A context chip cannot change that binding. Reads may continue on another branch of the same project. A transcript can finish saving on its own branch only while its project and directory still match.
  - The turn pins the [relay scope](../standards/ipc-and-mcp-contracts.md) before the first request. A project, directory or provider configuration mismatch stops further sends, including retries after tool results. An in-flight request never switches endpoints.
  - Streaming messages patch in place once per frame, strip internal fallback sentinels from visible provider/model badges, linkify `#id`, `@date`, `@entity` (with live avatars), `what-if/<slug>`, and file paths into interactive chips, and emit at most 2 converged follow-up action chips after completed write/diagnosis/onboarding turns (zero on pure Q&A or stopped turns).
- **Context compaction (`piAgentContext.ts`)**: Fits turns within loopback/remote model budgets by trimming old tool outputs first and summarizing aged-out prefixes while keeping the recent window verbatim.
- **Per-branch conversations & extraction (`agentConversations.ts`, `agentSkills.ts`)**: Keyed by `project::branch::conversation` and persisted host-side without system messages or raw tool `details`. Switching threads/branches keeps in-flight streams and pending approvals isolated per session while surfacing background busy/confirm badges; opening a `what-if/*` branch without a saved transcript forks `main`'s latest committed snapshot. Single-file and batch `sources/` extractions open dedicated threads (batch runs Phase-1 read-only planning aligned against existing `cases/*.md`).
- **BYOK settings (`SettingsByokIsland.tsx`, `workbench/settings/byok*.ts`)**: Manages `global` vs `project` (`inherit` or `override_global`) provider presets (`openai-compatible` / `openai` / `anthropic`), remote/catalog model discovery (`byok_list_models` → `byok_catalog_models` → bundled catalog), live connection probes (`byok_test_connection`), and switching between host-encrypted stored keys and zero-secret-on-disk `api_key_env`.
- **Model requests.** Desktop chat, quick capture and source extraction select the project override or inherit the global router. `RouterSection::api_key_for_request` checks `enabled` before resolving credentials. Disabled chat reports the disabled provider and structured writes use the offline parser. Disabling a provider preserves stored credentials. An explicit connection test uses the draft configuration.
  - The [structured capture client](../../crates/keystave-core/src/router.rs) speaks OpenAI-compatible chat over HTTP to loopback IPs or `localhost` with an explicit nonzero port. Other endpoints, including HTTPS and Anthropic, use offline structuring without unlocking the key store. Streaming chat retains its own protocol support. [Model gate regressions](../../crates/keystave-core/tests/model_gate.rs) check for zero connections when disabled or incompatible.
