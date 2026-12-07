# Built-in Assistant & BYOK Runtime

- **Owns**: `apps/desktop/src-tauri/src/{byok_proxy,agent_sessions,model_catalog}.rs`, `apps/desktop/src-tauri/examples/agent_ipc_stdio.rs`, `apps/desktop/src/pi*.ts`, `apps/desktop/src/workbench/agent/`, `apps/desktop/src/workbench/settings/byok*.ts`, `tests/agentic-e2e/`
- **Tests**:
  - Core & E2E: [`agenticE2e.test.ts`](../../tests/agentic-e2e/agenticE2e.test.ts), [`piAgentPermissions.test.ts`](../../apps/desktop/src/piAgentPermissions.test.ts), [`piHostTools.test.ts`](../../apps/desktop/src/piHostTools.test.ts), [`piLlmStream.test.ts`](../../apps/desktop/src/piLlmStream.test.ts), [`piAgentContext.test.ts`](../../apps/desktop/src/piAgentContext.test.ts), `workbench/agent/*.test.ts`, [`workbench.test.ts`](../../apps/desktop/src/workbench.test.ts), and Rust unit tests in `byok_proxy.rs`, `agent_sessions.rs`, `model_catalog.rs`, `lib.rs`
  - React Islands: [`firstRunOnboarding.test.tsx`](../../apps/desktop/src/workbench/agent/firstRunOnboarding.test.tsx), [`AgentLaunchpadIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentLaunchpadIsland.test.tsx), [`AgentActivityAndMenuIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentActivityAndMenuIsland.test.tsx), [`AgentComposerChromeIsland.test.tsx`](../../apps/desktop/src/workbench/ui/AgentComposerChromeIsland.test.tsx)
- **Related**: IPC `byok_*`, `agent_session_*` & `agent_tool_call` contracts: [`ipc-and-mcp-contracts.md`](../standards/ipc-and-mcp-contracts.md); transcript & `config.toml` layout: [`storage-and-bitemporal.md` §1](../arch/storage-and-bitemporal.md#1-colocated-multi-project-vault-layout); right drawer & source extraction trigger: [`workbench-and-editor.md`](workbench-and-editor.md); plugin `agent.*` slots: [`plugin-kernel.md`](plugin-kernel.md)

The assistant (`#agent-panel-view`, opened by default via the top bar's `对话` / `Chat` stage tab and also docked in the right drawer's `助理` / `Copilot` tab alongside the canvas) is Keystave's primary interaction surface. Built-in BYOK / local models and external MCP agents are presented as equal first-class engines, connected to the vault strictly through permission-gated tools.

---

## 1. Core Invariants

1. **Tools only, every call gated.** Every model tool call—plugin `agent.tool` entries included—passes `beforeToolCall` → `gateToolCall` → `classifyToolCall` + `gateFor` ([`piAgentPermissions.ts`](../../apps/desktop/src/piAgentPermissions.ts); each tool may declare an explicit `risk` in `AgentToolRisk`, while unknown or undeclared tools default to `write`). Settings, themes, API keys, projects, and domain modes are **never** tools.
2. **Recorded, branch-safe writes ([PIT-32, PIT-34](../lessons/pitfalls.md)).** Vault writes execute via host `agent_tool_call` (channel `agent`), record `mutation_log` entries returning `details.kind = "write_diff"` + `mutationId`, and keep mainline `.md` read-only on `what-if/*` branches (routing upserts to `upsert_what_if_node` and refusing `keystave_edit_document`).
3. **Host-confined keys.** BYOK secrets live exclusively in `0600` `~/.keystave/config.toml` (`[router]` globally, `[project_api_keys]` per project; `<project_dir>/.keystave/config.toml` holds only non-secret routing overrides). Snapshots expose only `api_key_set`, `api_key_hint` (`••••` + last 4 chars), and `api_key_available`; streams run host-side via `byok_proxy_stream`.
4. **First-run guided Agent setup (`#ks-first-run-onboarding`), Dual-track Agent launchpad & two-phase post-import onboarding.**
   - On a fresh install (`shouldAutoOpenFirstRunOnboarding` in `firstRunOnboardingModel.ts`: no persisted `FIRST_RUN_ONBOARDING_STORAGE_KEY` state, no registered/active project, BYOK unconfigured, zero MCP calls, and not in `headless_mcp`), `firstRunOnboarding.ts` opens the fullscreen split-stage `#ks-first-run-onboarding` (`data-onboarding-layout="fullscreen-editorial"`, `mode` → `configure` → `ready` with live topology readout) using `probe_agent_environment` to recommend Built-in, External MCP, or Both.
   - Inside `#ks-first-run-onboarding`, users can configure global BYOK presets/models/permissions (`configure_byok_provider`, `set_agent_permission`, with optional key visibility toggle), copy or self-check external MCP (`dispatch_builtin_mcp_rpc`, `set_mcp_permission`), skip anytime (`dismissFirstRunOnboarding` / `#onboarding-skip-btn` writing `"skipped"` without ever storing secrets in `localStorage`), or reopen from `#empty-workspace-agent-setup-btn` / `#settings-open-onboarding-btn`.
   - While `byok_configured` is false (`isByokReady` in `byokModel.ts`), `#agent-panel-view` and `[data-right-view-btn="agent"]` carry `data-byok-ready="false"`, the composer is disabled, and `#agent-byok-hijack-view` (`<AgentLaunchpadIsland>`, `data-byok-hijack-view="dual-agent-launchpad"`, `agentStore.ts`) presents two flat side-by-side columns without nested cards:
   - **Built-in Agent** (`#agent-launchpad-builtin-card`): auto-detected local Ollama / LM Studio activation from `probe_agent_environment` (confirmed via `#project-rules-confirm-popover` portaled into `#ks-react-portal`), unified `#agent-quick-provider-row` + `.ap-quick-provider-slider`, inline URL/key/model quick-enable (`#agent-quick-enable-btn`), and `#agent-hijack-open-byok-btn`.
   - **External Agent (MCP)** (`#agent-launchpad-mcp-card`): unified `#agent-hijack-tool-tabs` client snippets, `write_project_agent_rules` triggers for `AGENTS.md` / `CLAUDE.md` / `.cursor/rules/keystave.mdc` gated behind `#project-rules-confirm-popover` (`stepProjectRulesConfirmPopoverState`), `#agent-copy-onboard-prompt-btn`, and `#agent-open-activity-btn`.
   - Once active, `agentOnboardingModel.ts` adapts the empty chat state across `imported_sources` (flat hairline `sources/*.md` rows + Phase-1 read-only scan plan → explicit `confirm_onboard_execute` confirmation → Phase-2 extraction), `empty_kickoff` (mode-tailored 3-question interview), and `populated` projects.
5. **Untrusted output & faithful model turns ([PIT-30, PIT-31, PIT-33, PIT-39, PIT-40](../lessons/pitfalls.md)).** Replies render solely via `renderAgentMarkdown` (escaped HTML, no images, non-navigating `.ap-link`); `<keystave_context>` quotes cannot close their tag; configured models receive raw user prompts (keyword shortcuts run only on the keyless embedded planner) and surface provider errors directly; every session starts from `systemBaseline()`, replays non-empty thinking as `reasoning_content`, retries transient errors only before streaming begins, and styles `<pi-*>` light elements purely from `agent.css` (never inline `display`). One turn runs at a time (`agent.busy`).

---

## 2. Panel, Composer & Context Chips

- **Subviews & scroll stability**: `[data-agent-subview-btn]` switches `chat` (`#agent-conversation-bar`, `#agent-chat-feed`, composer) and `activity` (`#agent-activity-view` via `<AgentActivityAndMenuIsland>`: latest 12 mutations marking external `mcp:*` clients, `#agent-activity-unread`, and auto-follow via `detectExternalAgentMutationAndFollow`). Only explicit `openAgentPanel` (`Cmd+K` / `Cmd+J`) focuses `#agent-composer-input`; switching views preserves feed DOM and scroll unless `agentFeedVersion`, count, or language changed.
- **Composer (`agentComposer.ts`, `agentComposerModel.ts`, `agentContextChipsModel.ts`)**:
  - Offscreen-measured height transition (`COMPOSER_MIN_PX` `22` → `COMPOSER_FOCUSED_MIN_PX` `64` up to `COMPOSER_MAX_PX` `168`; stays expanded while holding a draft via `composerShouldExpand`). `mousedown` on composer buttons preserves input focus; IME composition never submits.
  - **Intent & slash/mentions (`<AgentComposerChromeIsland>`, `agentStore.ts`)**: `detectAgentIntent` shows `#agent-intent-hint` (`将写入 <file>`, clickable to flip) and selects follow-up chips. `/` (`#agent-slash-btn`) offers built-in `AGENT_SLASH_COMMANDS` (`/梳理`, `/场景` · `mode_design`, `/总结`, `/诊断`, `/实体`, `/推演`, `/沉淀`, `/提炼`, `/织入`) plus immediate user-executed plugin `agent.slashCommand`, `/tool <name>`, and `/cmd <id>` in `#agent-composer-popover`. `@` (`#agent-mention-btn`) pins entities, nodes, or files into `#agent-context-bar` (pinned `@` chips first, then live canvas-followed chips via `#agent-follow-canvas-btn`, folding overflow past `CONTEXT_CHIP_LIMIT = 3` into `+N`).
  - **Custom Mode Co-Creation (`mode_design`, no write tools)**: Triggered by `/场景` (`/mode`), the fresh-chat starter chip (`agent.suggestCustomMode`), `>= 3` `unclassified_kinds` (`agent.suggestClassifyKinds`), or `#new-proj-agent-custom-mode-toggle`. `buildModeDesignSkillPrompt` guides up to 3 concise domain questions and emits a fenced YAML block with language `keystave-mode`, which `agentMarkdown.ts` renders into an escaped `.ap-mode-draft-card` hydrated with live `validate_mode_draft` + `preview_mode_change` telemetry and explicit user buttons for `save_mode_to_library` / `apply_mode_to_project`.
  - **Model switcher**: `#agent-model-pill` + `#agent-model-scope-tag` (`MCP` / `全局` / `项目`) opens `#agent-model-switcher-popover` when configured.

---

## 3. Tool Catalog & Permission Gate

Registered in [`piAgentRuntime.ts`](../../apps/desktop/src/piAgentRuntime.ts) (`buildKeystaveTools`), [`piHostTools.ts`](../../apps/desktop/src/piHostTools.ts), and [`piUserActions.ts`](../../apps/desktop/src/piUserActions.ts):

| Tool | Risk | Behavior |
| :--- | :--- | :--- |
| `keystave_recall` | `read` | FTS5 + 2-hop graph recall for active branch & scrubber (`RESULT_CHARS` ≤ 12,000). |
| `keystave_overview` / `keystave_list_sources` / `keystave_read_document` | `read` | Host project overview (including `source_inventory`); `sources/` listing with extraction status; document Markdown (`DOCUMENT_CHARS` ≤ 30,000). |
| `keystave_edit_document` | `write` | Exact-text undoable replacement strictly on free-form `sources/*` notes (refuses `cases/*`, `principles/*`, and `what-if/*`). |
| `keystave_upsert` | `write` | Host `nodes` upsert or `submit_cmd_k_dump` (`addedNodeIds`); routes to `upsert_what_if_node` on `what-if/*`. |
| `keystave_invalidate` | `read` (`write` if `apply: true`) | Snapshot stale/falsified audit, or host non-destructive falsification when `apply: true`. |
| `keystave_branch_what_if` / `keystave_distill_principle` | `read` (`write` if auto/immediate) | Renders interactive proposal/draft card, or executes `create_what_if_branch` / `distill_principle` (`distilledPrincipleId`). |
| `keystave_navigate` | `view` | `open_document`, `focus_node`, `set_time_slice`, `highlight_entity`, `switch_branch`, `set_view` (`2d`, `3d`, or registered `canvas.view` id via `listAvailableCanvasViewsForAgent`). |
| `keystave_create_document` / `keystave_extract_source` | `write` | Creates case/source note; extracts source passage into case citing it. |
| `keystave_manage_what_if` / `keystave_undo` | `danger` | `delete_step` / `promote` / `discard` on `what-if/*`; reverts `mutation_log` entry by id. |
| plugin `agent.tool` | `risk` (`write` default) | Dynamic plugin tools (`setDynamicPluginTools`); optional `parameters` JSON Schema & explicit `risk`, plain-text/JSON output with thrown error propagation, cannot shadow any built-in tool (including `keystave_list_sources`) or downgrade built-in risk. |

**Permission matrix (`[agent] permission` via `set_agent_permission`, normalized to `confirm_risky`)**:
- `read_only`: allows `read`/`view`, blocks `write`/`danger`.
- `confirm_writes`: confirms `write` and `danger`.
- `confirm_risky` *(default)*: allows `write`, confirms `danger`.
- `autonomous`: allows all.
Confirmations render an in-feed `.ap-confirm` card (`summarizeToolCall` in `agentConfirm.ts`) awaiting user allow/decline; declines/aborts return a non-retriable tool refusal so the turn finishes cleanly.

---

## 4. Turn Execution, Compaction, Conversations & BYOK Settings

- **Turn & streaming (`piAgentRuntime.ts`, `piLlmStream.ts`, `agentRelay.ts`)**: Appends `<keystave_context>` (`describeCanvasContext`, up to `MAX_PINNED = 8` chips) and `describePermission`. Streams OpenAI `/chat/completions` or Anthropic `/v1/messages` (`max_tokens` 4096) via immediate-return `byok_proxy_stream` + `Channel<RelayEvent>` ([PIT-48](../lessons/pitfalls.md)), patching `<pi-assistant-message data-streaming="true">` once per rAF (`runStreamingAgentTurn`) and linkifying `#node-id`, `@YYYY-MM-DD`, `what-if/<slug>`, file paths, and bold `@entity` into `.ap-ref` chips (`linkifyAgentRefs` in `agentRender.ts`). Retries `isTransientProviderError` twice (`1.5s`, `4s`) strictly before first streamed token.
  - Entity context chips (`.ap-ctx-chip.kind-entity` in `<AgentComposerChromeIsland>` and sent messages), bold `.ap-ref.ref-entity` chips, and `highlight_entity` follow-up chips (`renderChipButtons`) embed `14×14` built-in entity avatars refreshed via `getEntityAvatarStoreVersion`.
- **Context window compaction (`piAgentContext.ts`)**: `fitContext` enforces window budgets (`32,768` loopback, `128,000` remote, minus reply reserve ≤ `16,384`): trims older tool outputs to `1,200` chars, then summarizes aged-out prefixes while keeping the recent window verbatim (≤ `20,000` tokens).
- **Per-branch conversations & extraction (`<AgentActivityAndMenuIsland>`, `agentConversations.ts`, `agentSkills.ts`)**: Keyed `project::branch::conversation`, listed/searched in `#agent-conversation-menu` portaled into `#ks-react-portal` (`filterConversationMenuItems`; 2-click delete within `DELETE_CONFIRM_MS = 3000`), saving ≤ `MAX_SAVED_MESSAGES` (`400`) without system messages or tool `details`. Opening a `what-if/*` branch without a saved transcript forks `main`'s open conversation. `runSourceExtractionViaAgent` (`提炼为节点` / `/提炼`) always opens a dedicated thread titled `提炼 · <file>#L<range>`.
- **Settings › BYOK (`SettingsByokIsland.tsx`, `byokSettingsStore.ts`, `byokSettings.ts`, `byokProbe.ts`, `byokModelCombobox.ts`)**: Switches `global` vs `project` (`inherit` or `custom` `override_global = true`), presets (`openai-compatible` / `openai` / `anthropic` in `#byok-provider-preset-cards` synced via `data-active-provider-preset` + `.ks-byok-provider-slider`), masked key preservation (`resolveByokApiKeyPlaceholder`), model chips (`#byok-models-chip-list`) + `#byok-model-combobox-portal` (`byok_list_models` → `byok_catalog_models` → bundled catalog, `reconcileByokModelsWithRemote`), and connection testing (`#byok-test-connection-btn` → `#byok-probe-status`).
