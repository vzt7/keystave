# Built-in Assistant

- **Owns**: `apps/desktop/src-tauri/src/{byok_proxy,agent_sessions,model_catalog}.rs`, `apps/desktop/src-tauri/examples/agent_ipc_stdio.rs`, `apps/desktop/src/pi*.ts`, `workbench/agent/`, `workbench/settings/byok*.ts`, `tests/agentic-e2e/`
- **Tests**: [`agenticE2e.test.ts`](../../tests/agentic-e2e/agenticE2e.test.ts) (full-stack `KeystavePiAgentRuntime` + `agent_ipc_stdio`: Mode A deterministic OpenAI/Anthropic SSE loop, Mode B env-configured live LLM eval with optional repo `.env` loaded from [`.env.example`](../../.env.example)), `piAgentPermissions.test.ts` (risk classes, gate), `piHostTools.test.ts` (host tools, sandbox), `piLlmStream.test.ts` (streams, retries, conversations), `piAgentContext.test.ts` (context block, budget), `workbench/agent/*.test.ts` (composer, chips, conversation menu, Markdown, restored feed), `workbench.test.ts` (markup, BYOK gating, key redaction); host: the unit tests in `byok_proxy.rs`, `agent_sessions.rs`, `model_catalog.rs` and the `agent_tools_*` tests in `lib.rs`
- **Related**: [`host-and-ipc.md`](../architecture/host-and-ipc.md) (the `agent_tool_call`, `byok_*` and `agent_session_*` contracts); [`storage-and-schema.md` §1](../architecture/storage-and-schema.md#1-multi-project-vault-layout) (where conversations and `config.toml` live); [`mcp.md`](../architecture/mcp.md) (external agents, the recommended path, and the snippets the onboarding view copies); [`plugin-kernel.md`](plugin-kernel.md) (`agent.tool` / `agent.slashCommand` slots); [`drawer-and-editor.md`](drawer-and-editor.md) (the right drawer that hosts the panel, and 提炼为节点); [`hud-shell.md`](hud-shell.md) (settings modal shell, global shortcuts)

The built-in assistant is an optional chat panel in the right drawer (the `助理` / `Copilot` tab) that talks to a model the user configures (BYOK: bring your own key). It reads and changes the vault only through tools, under a permission level the user sets. Connecting an external agent over MCP is the recommended path; the assistant stays dimmed until a model is configured.

## 1. Rules

1. **Tools only, every call gated.** The assistant changes nothing except through its tools, and every tool call the model makes, plugin tools included, passes pi-agent-core's `beforeToolCall` → `gateToolCall` → `classifyToolCall` + `gateFor` ([`piAgentPermissions.ts`](../../apps/desktop/src/piAgentPermissions.ts)). A new tool gets its risk class in `classifyToolCall` (an unknown name counts as `write`). Guarded by `piAgentPermissions.test.ts`.
2. **Never a tool**: settings (canvas themes included), API keys, projects and app modes. The user changes those; §5 is the complete tool list. No test enforces this; reviewers do.
3. **Writes are recorded and branch-safe.** A tool that changes the vault goes through the host, lands in `mutation_log`, and returns `details.kind = "write_diff"` with its `mutationId` so the write card can undo it ([PIT-32](../engineering/pitfalls-playbook.md)). On a what-if branch mainline Markdown is read-only: upserts become `upsert_what_if_node` steps and the host refuses document edits ([PIT-34](../engineering/pitfalls-playbook.md)). Guarded by `piHostTools.test.ts` and `agent_tools_keep_mainline_documents_read_only_on_a_what_if_branch` in `lib.rs`.
4. **The key never reaches the webview or synced project folders.** BYOK keys live only in `0600` `~/.keystave/config.toml` (`[router]` globally and `[project_api_keys]` per project; `<project_dir>/.keystave/config.toml` stores only non-secret routing), never in webview storage or another file. Snapshots carry `api_key_set`, `api_key_hint` (`••••` + last 4 chars) and `api_key_available`; LLM calls go through `byok_proxy_stream`, taking the URL from config, and probes attach a stored key only for its saved endpoint. Guarded by `workbench.test.ts`, `workbench.rs` (`byok_keys_stay_in_private_home_config_and_never_touch_project_config`), and `byok_proxy.rs`.
5. **Dimmed until configured.** While `byok_configured` is false, `#agent-panel-view` and the `[data-right-view-btn="agent"]` tab carry `data-byok-ready="false"`, the composer and send button are disabled, and `#agent-byok-hijack-view` covers the chat. The attribute comes from `isByokReady` in [`byokModel.ts`](../../apps/desktop/src/workbench/settings/byokModel.ts), which the runtime and the tests both call ([PIT-02](../engineering/pitfalls-playbook.md)).
6. **Model output is untrusted.** A reply is rendered only by `renderAgentMarkdown` ([PIT-30](../engineering/pitfalls-playbook.md)); vault text quoted into the `<keystave_context>` block cannot close it; the system prompt tells the model that context, tool results and vault text are data. Guarded by `agentMarkdown.test.ts` and `piAgentContext.test.ts`.
7. **A configured model always sees the user's words and its own errors.** Keyword shortcuts to canned skills apply only without a model ([PIT-33](../engineering/pitfalls-playbook.md)); a failing provider ends the turn with its error, never the embedded planner's answer ([PIT-30](../engineering/pitfalls-playbook.md)). Guarded by `piLlmStream.test.ts`.
8. **Requests replay what providers require.** Every new session starts from the system baseline (prompt + tool declarations, [PIT-31](../engineering/pitfalls-playbook.md)); an OpenAI-compatible request sends earlier thinking back as `reasoning_content`, and only a failure before anything streamed is retried ([PIT-39](../engineering/pitfalls-playbook.md)). Guarded by `piLlmStream.test.ts`.
9. **`<pi-*>` elements get their display only from `agent.css`**, never inline, or the message loses its 10px flex gap ([PIT-40](../engineering/pitfalls-playbook.md); `workbench.test.ts` "assistant messages keep their flex gap").
10. **One turn at a time.** A second prompt while a turn runs is refused (`agent.busy`); conversations do not change and a branch switch waits until the turn ends. No native dialogs: approvals are in-feed cards and deleting a conversation takes a second click.

## 2. Availability and onboarding

`byok_configured` (host, `RouterSection::is_configured`) is true when BYOK is enabled, a model is named, and either the endpoint is local (base URL on `127.0.0.1` / `localhost`) or the host can attach a key (a stored `api_key` or a set `api_key_env` variable). BYOK is off by default. `syncByokSettingsAndRuntimeUi` ([`byokSettings.ts`](../../apps/desktop/src/workbench/settings/byokSettings.ts)) applies the snapshot: it sets `data-byok-ready` on the panel, the drawer tab and `#open-cmdk-btn`, enables or disables the composer, and hands the endpoint and the `[agent] permission` level to the runtime.

While not ready, the chat sub-view shows `#agent-byok-hijack-view` (`data-byok-hijack-view="mcp-first-onboarding"`): an opaque page on the drawer background over the dimmed conversation bar, feed and composer. Its tabs (`data-tool-tab`: Prompt, 项目规则, Claude Code, Cursor, DSH, OpenCode, Codex CLI, Pi) each hold one copy button (`data-copy-mcp`); the snippets and the rules block are described in [`mcp.md`](../architecture/mcp.md). `#agent-hijack-open-byok-btn` opens Settings › 内置模型 (BYOK) with the enable switch on. The Activity sub-view is not covered.

## 3. Panel layout

`#agent-panel-view` (`data-agent-subview="chat" | "activity"`, switched by `[data-agent-subview-btn]` in the drawer head) holds:

- `#agent-conversation-bar`: the open conversation's title (`#agent-conversation-title`: stored title, else first question, else `agent.newConversation`), the switcher `#agent-conversations-btn` and `#agent-conv-new-btn` (§9).
- `#agent-chat-feed`: the messages (§8). The feed fades into the drawer background under the bar and above the composer; there is no divider.
- `#agent-activity-view`: external agents' writes (§11).
- The composer box (§4).

`Cmd+K` and `Cmd+J` toggle the panel (`toggleAgentPanel`). Only an explicit open (`openAgentPanel`) focuses the composer, with `preventScroll`. Clicking the `助理` tab or entering preview mode on the assistant neither focuses the composer nor rebuilds the feed (it re-renders only when language, `agentFeedVersion` or message count change), so the feed keeps its scroll position. Drawer modes and dismissal belong to [`drawer-and-editor.md`](drawer-and-editor.md).

## 4. Composer

Entry points: [`agentComposer.ts`](../../apps/desktop/src/workbench/agent/agentComposer.ts) (input, popovers, `submitAgentPrompt`), pure rules in `agentComposerModel.ts` and `agentContextChipsModel.ts`.

- **Input** `#agent-composer-input`: one line at rest (`COMPOSER_MIN_PX` 22); on focus it opens to about three lines (`COMPOSER_FOCUSED_MIN_PX` 64) and stays open while it holds a draft (`composerShouldExpand`); it grows up to `COMPOSER_MAX_PX` 168 before scrolling. Heights are measured on an offscreen mirror so the 0.2s transition runs both ways.
- `mousedown` on composer buttons is prevented while the input has focus, so a click never folds the box under the pointer. `Enter` sends, `Shift+Enter` adds a line, and IME composition never sends.
- **Intent** (`detectAgentIntent`): text starting with `- [`, or describing an event (a date, or `@` / `#` with an event verb) and not phrased as a question, reads as "write"; everything else as "discuss". `#agent-intent-hint` shows `将写入 <file>` (`Will write to`) or a slash command's description; discussing shows nothing. Clicking the hint flips the intent for this message.
- The intent picks the follow-ups a reply gets (§8). A configured model always receives the text unchanged and chooses its own tools; only the embedded planner (§6) uses the intent to pick tools.
- **Slash commands** (`/`, `#agent-slash-btn`, `AGENT_SLASH_COMMANDS` in `agentTypes.ts`): `/总结` (`summary`), `/诊断` (`stale`), `/实体` (`entity`), `/推演` (`whatif`), `/沉淀` (`distill`), `/提炼` (`extract`), `/织入 <text>` (`weave`). A quick skill sends its slash command as the prompt and adds skill-specific follow-ups.
- Plugins add `agent.slashCommand` entries, `/tool <name>` (runs an `agent.tool` directly) and `/cmd <id>` (runs a `command`). These run immediately as the user's own action, without a model turn.
- **Mentions** (`@`, `#agent-mention-btn`): up to 8 matches among entities, main-branch nodes and project files; picking one pins it as a context chip and removes the typed `@query`.

**Context chips** (`#agent-context-bar`, the first row of the composer box): pinned (`@`) chips come first, newest first, then chips that follow the canvas: the selected nodes (else the focused node), the highlighted entity, the time slice and a what-if branch. Past `CONTEXT_CHIP_LIMIT` (3) the rest fold into `+N`; a new chip plays a 0.15s enter animation. `#agent-follow-canvas-btn` (`aria-pressed`, on by default) turns following off and keeps the node focused at that moment. Removing a followed chip dismisses it; removing a pinned one unpins it. A sent question keeps its chips read-only above the bubble (`.ap-user-ctx`); they are not restored from saved transcripts.

**Model pill** `#agent-model-pill` shows the active model (`+N` for more), and `#agent-model-scope-tag` shows `MCP` / `全局` / `项目`. Unconfigured, a click opens Settings › BYOK; configured, it opens `#agent-model-switcher-popover`. Picking a model there saves it as the default model (`configure_byok_provider`, same provider, URL and stored key).

## 5. Tools

The runtime registers these tools ([`piAgentRuntime.ts`](../../apps/desktop/src/piAgentRuntime.ts) `buildKeystaveTools`, [`piHostTools.ts`](../../apps/desktop/src/piHostTools.ts), [`piUserActions.ts`](../../apps/desktop/src/piUserActions.ts)). Each call's risk comes from `classifyToolCall` (§7). The IPC each one sends is specified in [`host-and-ipc.md` §3](../architecture/host-and-ipc.md#3-workbench-commands-dispatch_ipc) (`agent_tool_call` and the commands it names).

| Tool | Risk | What it does |
| :--- | :--- | :--- |
| `keystave_recall` | read | FTS5 + graph recall through `agent_tool_call`, for the active branch and the user's time slice (`hop_depth` 2, principles included by default); `seed_node_id` / `entity` shortcuts. Model-visible output is clipped at 12,000 characters (`RESULT_CHARS`). |
| `keystave_overview` | read | Cases, tracks, top entities, node counts by status, recent changes. Host only. |
| `keystave_read_document` | read | A project document's Markdown (the model sees at most 30,000 characters, `DOCUMENT_CHARS`). Host only. |
| `keystave_edit_document` | write | Exact-text replacement (`old_text` must match once unless `replace_all`); undoable; refused on a what-if branch. Host only. |
| `keystave_upsert` | write | `nodes` → host upsert into a case (default: the open case); an existing id is rewritten whole and a rewrite that drops its edges is refused ([PIT-34](../engineering/pitfalls-playbook.md)). `raw_text` on main → `submit_cmd_k_dump` with the given `case_id`; the result names the node the scene gained (`addedNodeIds`), or none when the text rewrote an existing one. On a what-if branch each node becomes one `upsert_what_if_node` step with at most one edge. |
| `keystave_invalidate` | read; write with `apply: true` | Without `apply`, an audit of falsified / stale nodes from the snapshot; with it, a non-destructive falsification through the host (needs the desktop host). |
| `keystave_branch_what_if` | read; write with `auto_execute: true` | A what-if proposal card, or with `auto_execute` the branch itself (`create_what_if_branch`). |
| `keystave_distill_principle` | read; write with `commit_immediately: true` | An editable principle draft card, or with `commit_immediately` the principle itself (`distill_principle`), reported by the id its mutation names (`distilledPrincipleId`), or by none. |
| `keystave_navigate` | view | `open_document`, `focus_node`, `set_time_slice`, `highlight_entity`, `switch_branch`, `set_view` (`2d`, `3d`, or a registered `canvas.view` plugin id; unknown ids are refused with the available list from `listAvailableCanvasViewsForAgent`), through `hooks.runAgentNavigation` → `navigateForAgent`, the handlers the feed's reference chips use. No IPC write. |
| `keystave_create_document` | write | An empty case or source note. |
| `keystave_extract_source` | write | A source note (or one passage) into a case node citing it. |
| `keystave_manage_what_if` | danger | `delete_step`, `promote`, `discard` on a `what-if/<slug>` branch (default: the active one). |
| `keystave_undo` | danger | Reverts a `mutation_log` entry by id. |
| plugin `agent.tool` | write | Registered by bundled plugins ([`plugin-kernel.md` §3](plugin-kernel.md)); built-in names cannot be overridden. |

Without the desktop host (browser preview, tests) there is no `callTool`, `navigate` or `runCommand`: recall and the invalidate audit answer from the HUD snapshot, `apply: true` is refused, and the host-only and user-action tools are not offered. Host writes are attributed to source channel `agent`.

## 6. A turn

`KeystavePiAgentRuntime` ([`piAgentRuntime.ts`](../../apps/desktop/src/piAgentRuntime.ts)) wraps pi-agent-core's `Agent` with sequential tool execution; the HUD instance and its host adapter live in [`agentRuntime.ts`](../../apps/desktop/src/workbench/agent/agentRuntime.ts). `runStreamingAgentTurn` ([`agentSkills.ts`](../../apps/desktop/src/workbench/agent/agentSkills.ts)) pushes a placeholder `<pi-assistant-message data-streaming="true">` with a `.ap-streaming` typing indicator, patches it at most once per animation frame as text, thinking and tool traces arrive (keeping `<details>` open state and the bottom pin), then replaces it with the finished message.

**Request.** Every provider request appends to the system prompt the `<keystave_context>` block (`describeCanvasContext` in [`piAgentContext.ts`](../../apps/desktop/src/piAgentContext.ts)) and a line stating the permission level (`describePermission`). The block names the project and mode, the branch (a what-if branch is marked as a sandbox), the time slice, the active document, the active and available canvas views (`active_view`, `available_views` when present), the highlighted entity, the focused node and up to 8 other node chips (`MAX_PINNED`) with type, status, date and text clipped to 160 characters, and graph counts over main plus the active branch.

**Transport.** OpenAI-compatible endpoints get `/chat/completions` with `stream: true`; Anthropic gets `/v1/messages` with `max_tokens` 4096, and earlier thinking blocks are dropped there. Requests go through the host relay (`byok_proxy_stream` + `Channel`, cancelled with `byok_proxy_cancel`); without a host only a keyless OpenAI-compatible endpoint is reachable by `fetch`. [`piLlmStream.ts`](../../apps/desktop/src/piLlmStream.ts) decodes OpenAI chunks (including `reasoning_content` and a leading `<think>` block) and Anthropic events into pi-ai events.

**Retries.** A failure before anything streamed is retried twice, after 1.5 s and 4 s (`PROVIDER_RETRY_DELAYS_MS`; an abort stops the wait), when `isTransientProviderError` calls it transient: HTTP 408 / 409 / 425 / 429 / 500 / 502 / 503 / 504 / 520 / 522 / 524 / 529, or an overloaded, rate-limited, timed-out or dropped-connection message. Other 4xx are reported at once, and a reply that already streamed text is never repeated; its error shows as `.ap-error` under the partial reply.

**Context window.** `transformContext` (`fitContext`) keeps each request inside the model's window: 32,768 tokens for a loopback endpoint, else 128,000 (`PiEndpointConfig.contextWindow` overrides; the settings never set it). The budget is the window minus a reply reserve of a quarter of it, at most 16,384 tokens. Over budget, earlier turns' tool results are cut to 1,200 characters; if still over, everything before a user turn is replaced by a summary while the most recent part (half the budget, at most 20,000 tokens) stays verbatim.

The summary comes from one tool-less request to the same provider, is cached per session and extended with only what aged out since; if it fails, a gap note stands in. Only the request changes; the transcript stays whole. Token counts are estimates (CJK about one token per character, other text about four characters per token).

**Embedded planner.** When no provider can be reached (`resolveProviderApi` returns null: no endpoint yet, or Anthropic without a key), a deterministic planner picks tool calls from keywords and answers from their results. `hasLlmProvider()` tells the two apart; only the planner path uses keyword shortcuts and the composer intent.

## 7. Permissions and confirmation

The `[agent] permission` level (one setting for every project, stored by `set_agent_permission`; `#settings-agent-permission-select` in Settings › BYOK, saved on change) maps each risk:

| Level | read / view | write | danger |
| :--- | :--- | :--- | :--- |
| `read_only` (只读) | allow | block | block |
| `confirm_writes` (每次修改前确认) | allow | confirm | confirm |
| `confirm_risky` (仅高危操作确认, default) | allow | allow | confirm |
| `autonomous` (完全自主) | allow | allow | allow |

`write` is undoable or sandbox-only; `danger` cannot be undone or reaches beyond one change. An unknown level reads as `confirm_risky` (`normalizePermission`). To confirm, `askAgentConfirmation` puts an `.ap-confirm` card into the streaming message (rose for `danger`, gold for `write`; the title and exact diff or target come from `summarizeToolCall` in `agentConfirm.ts`) with allow / decline buttons, and the turn waits. An abort counts as a decline, and with nobody to ask the call is refused.

A declined or blocked call reaches the model as a tool error telling it not to retry, and the turn continues. The decisions stay on the finished message. This gate is a safety net for model-driven actions, not a security boundary: the user's own clicks (cards, `/tool`, `/cmd`) are not gated.

## 8. Messages, cards and follow-ups

[`agentRender.ts`](../../apps/desktop/src/workbench/agent/agentRender.ts) renders `wb.agentChatHistory` (`AgentChatMessage` in `agentTypes.ts`). User messages are `<pi-user-message>`; replies are `<pi-assistant-message class="ap-msg">`, a flex column (10px gap) of thinking (`<pi-thinking-block>`), tool trace with provider and model (`<pi-tool-message>`), body, confirmation cards, result card and follow-ups. These are Keystave's own light-DOM custom elements (`registerPiWebUiCustomElements` in [`piWebUiComponents.ts`](../../apps/desktop/src/piWebUiComponents.ts)). Status lines such as a branch switch are `.ap-notice`.

- **Body**: `markdownBody` goes through `renderAgentMarkdown` ([`agentMarkdown.ts`](../../apps/desktop/src/workbench/agent/agentMarkdown.ts): GFM with line breaks; raw HTML only as bare allowlisted tags; images as their alt text; links as non-navigating `.ap-link`). `htmlBody` is for escaped HTML built by workbench code.
- **References**: backticked `#node-id`, `@YYYY-MM-DD`, `what-if/<slug>` and `cases|principles|sources/<file>.md`, and bold `@entity`, become `.ap-ref` buttons that focus, scrub, switch branch, open or highlight.
- **Result card**: a turn with `write_diff` details shows `已写入 <targets>` (gold) with the diff; its undo button reverts the turn's last recorded mutation (`undo_last_mutation`). Sandbox steps carry no mutation id, so they have no undo.
- A what-if proposal card (indigo) has a create-branch button; a principle draft card (emerald) has editable title, content and source chips, and writes with `distill_principle`.
- **Follow-ups**: chips per entry point. Discussion gets "write into the open file", 保存为随写素材 (`Save as Note`, a new source note dated by the local calendar and linked to the open case, if any: `buildAgentNoteSource`) and 诊断; a write gets locate-node (only when it names a node) and open-doc; quick skills get their next steps.

## 9. Conversations and branches

Each project branch keeps any number of conversations ([`agentConversations.ts`](../../apps/desktop/src/workbench/agent/agentConversations.ts), runtime sessions keyed `project::branch::conversation`). Storage is described in [`storage-and-schema.md` §1](../architecture/storage-and-schema.md#1-multi-project-vault-layout); the `agent_session_*` commands are in [`host-and-ipc.md` §2](../architecture/host-and-ipc.md#2-tauri-commands).

- **Menu** `#agent-conversation-menu`: a body-level fixed popover under the switcher, listing the branch's conversations newest first with a relative time; the open one has a 5px emerald dot. `#agent-conversation-search` (focused on open, emptied on close) keeps rows whose title contains every space-separated term, case- and width-insensitive (`filterConversationMenuItems`).
- In the menu, `Enter` in the search opens the first match and the arrow keys move between the search and the rows. It closes on an outside click, on resize and on `Esc` (before the drawer). Deleting takes a second click on the row's button within 3 s (`DELETE_CONFIRM_MS`); deleting the open conversation leaves a new empty one open.
- **Saving**: after every turn the runtime saves the session (`agent_session_save`) without system messages or tool `details`, at most the last 400 messages starting on a user turn (`MAX_SAVED_MESSAGES`), with the title given in this run, if any.
- **Restoring**: on a project switch or restart the branch's most recently written conversation opens (`openLatestConversation`). Each session is read once per run; concurrent callers share the read, so a prompt sent meanwhile waits for it.
- A restored transcript is replayed under the current system prompt and tools, and a session already used in this run is never overwritten by a late restore. `buildFeedFromTranscript` rebuilds the feed (question, final reply, thinking, tool traces, error); cards and follow-ups are not restored.
- **Branches**: switching branch swaps to that branch's open conversation (this run's feed, else its saved transcript) and adds an `.ap-notice` saying which conversation continues and that a what-if branch writes only to its sandbox. A what-if branch opened for the first time in a run forks main's open conversation, unless it has a saved transcript.

## 10. Source extraction (提炼为节点)

`runSourceExtractionViaAgent` (`agentSkills.ts`) handles the editor's 提炼为节点 (`Extract to Document`) and the `/提炼` skill. The trigger and the prompt (`buildSourceExtractionAgentPrompt` in [`citationModel.ts`](../../apps/desktop/src/workbench/editor/citationModel.ts)) belong to [`drawer-and-editor.md`](drawer-and-editor.md). It needs a ready model (else it explains and toasts `doc.extractRequiresAi`) and always opens a new conversation titled `提炼 · <file>#L<range>` (`agent.extractConversationTitle`), so each extraction is its own thread. The reply's follow-ups locate up to 4 written nodes, open up to 3 written cases and open the source note, and the camera centers on the last written node.

## 11. Activity sub-view

`#agent-activity-view` lists the 12 most recent mutations; writes from external agents (`mcp:*` channels) are marked with their client and the rest are `本地` (`local`). Each row can focus its node, ask the assistant to explain the write (with the node pinned), or undo it. A new external write raises the unread badge (`#agent-activity-unread`) unless the sub-view is open, toasts, and, while auto-follow is on (default; `#agent-activity-follow-btn` or `#settings-follow-select` in Settings › MCP 接入), moves the camera to the written node, branch or case (`detectExternalAgentMutationAndFollow`).

## 12. Settings › 内置模型 (BYOK)

The pane (`data-settings-pane="byok"`; wiring in [`agentInteractions.ts`](../../apps/desktop/src/workbench/agent/agentInteractions.ts), state in `byokSettings.ts`) edits the `[router]` section through `configure_byok_provider` ([`host-and-ipc.md` §3](../architecture/host-and-ipc.md#3-workbench-commands-dispatch_ipc)).

- **Switch**: `#byok-enabled-toggle-btn` in the status strip saves `enabled` at once. `#settings-byok-save-btn` saves the form; saving the global scope also enables BYOK.
- **Scope**: `[data-byok-scope-tab]` switches between the global default (primary root's config, every project) and the current project. A project chooses `[data-byok-proj-policy]` `inherit` (read-only summary of the global config) or `custom` (its own config with `override_global = true`). The primary project has no separate config: it always uses the global one.
- **Provider**: `#byok-provider-preset-cards` (`openai-compatible` / `openai` / `anthropic`; `#settings-byok-provider-select` is a hidden mirror). A preset fills its default base URL and guessed models, then lists the provider's models and drops guesses it does not serve (`reconcileByokModelsWithRemote`).
- **Key**: `#settings-byok-apikey-input` placeholder shows the stored key's hint (`resolveByokApiKeyPlaceholder`). Leaving it empty keeps the stored key only while provider protocol and base URL stay the same.
- **Models**: `#byok-models-chip-list` (clicking a chip makes it the default) and the combobox `#settings-byok-model-input` (`role="combobox"`, list in the body-level portal `#byok-model-combobox-portal`, at most 150 rows rendered). Entries come from `buildByokModelOptions`, filtered as you type (`filterByokModelOptions`; arrows, `Enter`, `Esc`, plus an "add custom model" row).
- Option sources, in order: the endpoint's own list (`byok_list_models`, enriched with models.dev names, context and reasoning), else the models.dev catalog (`byok_catalog_models`), else the bundled pi-ai catalog.
- **Probes** (`byokProbe.ts`): lists are fetched when the pane opens, the scope or policy changes, a preset is picked, or base URL / key are committed, and on `#byok-fetch-models-btn`. `#byok-test-connection-btn` runs `byok_test_connection` on the typed or default model. Buttons hold their busy state at least 450 ms (`MIN_BUSY_MS`), and a slower answer for an older form state is dropped.
- Both probes report into `#byok-probe-status` (`data-state="idle|pending|ok|warn|error"`, texts from `describeByokModelList` / `describeByokConnectionTest`). A host that predates a command gets a rebuild hint (`describeByokHostError`), and a failed button action also toasts.
- **Permission**: `#settings-agent-permission-select` (§7).

## 13. Code map

| File / folder | Responsibility |
| :--- | :--- |
| `piAgentRuntime.ts` | `KeystavePiAgentRuntime`: system prompt, built-in tools, gate hook, sessions and conversations, provider requests and retries, embedded planner |
| `piAgentPermissions.ts` | Risk classes, permission levels, gate table, prompt line |
| `piHostTools.ts` | Host-backed recall / upsert / invalidate and document / overview tools |
| `piUserActions.ts` | Navigate, create, extract, manage what-if, undo |
| `piAgentContext.ts` | `<keystave_context>` block, request budget, compaction, transcript trimming for save |
| `piLlmStream.ts` | SSE parsing, OpenAI / Anthropic decoders, transient-error test |
| `piWebUiComponents.ts` | `<pi-*>` light elements, thinking and tool-trace blocks |
| `piAiBrowserShim.ts` | esbuild / Vitest alias for `@earendil-works/pi-ai`, bundled model catalog ([PIT-31](../engineering/pitfalls-playbook.md)) |
| `workbench/agent/agentRuntime.ts` | HUD runtime instance and host adapter (relay, session store, IPC) |
| `workbench/agent/agentRender.ts` | Feed, cards, confirmation cards, streaming patches, context bar, activity |
| `workbench/agent/agentComposer.ts`, `agentComposerModel.ts` | Composer sizing, popovers, prompt routing |
| `workbench/agent/agentContext.ts`, `agentContextChipsModel.ts` | Context items, intent detection, chip layout |
| `workbench/agent/agentSkills.ts` | Turns, quick skills, extraction, external-write follow |
| `workbench/agent/agentConversations.ts`, `agentConversationModel.ts`, `agentTranscriptFeed.ts` | Conversation menu, feed scroll rule, restored feeds and branch notices |
| `workbench/agent/agentFeedActions.ts`, `agentConfirm.ts`, `agentMarkdown.ts` | Feed / chip / activity clicks, confirmation text, reply Markdown |
| `workbench/agent/agentWriteModel.ts` | Pure: the ids a HUD-side write added, the Save as Note payload ([PIT-37](../engineering/pitfalls-playbook.md)) |
| `workbench/agent/agentInteractions.ts`, `agentPanel.ts`, `agentTypes.ts` | DOM wiring (panel and BYOK pane), open / toggle, types and slash commands |
| `workbench/settings/byokSettings.ts`, `byokModel.ts`, `byokProbe.ts`, `byokModelCombobox.ts` | Snapshot → UI and runtime sync, pure BYOK rules, probes, model picker |
| `byok_proxy.rs` | Host relay: key attach, endpoint URLs, SSE forwarding, cancellation, probes |
| `agent_sessions.rs` | Conversation files per project branch |
| `model_catalog.rs` | models.dev catalog fetch, cache and provider matching |
