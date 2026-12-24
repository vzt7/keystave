<p align="center">
  <img src="assets/brand/keystave-banner.svg" alt="Keystave — Capture ideas. Organize and explore with your agent." width="100%" />
</p>

<p align="center">
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/github/v/release/vzt7/keystave?style=flat-square&label=Release&color=27272a" alt="Release" /></a>
  <a href="https://github.com/vzt7/keystave/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vzt7/keystave/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-27272a?style=flat-square" alt="Platform: macOS | Windows | Linux" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-27272a?style=flat-square" alt="License: MITNC-1.0" /></a>
</p>

# Keystave

**You take notes. Your agent keeps the connections up to date.**

Keystave keeps your original words in local Markdown. Write in Keystave, use your favorite editor, or let an agent manage the files. With **Auto-organize** on, the built-in agent links new information to earlier notes and can flag decisions worth revisiting.

Explore the canvas yourself or ask the agent to walk you through a decision. Follow a link back to the exact lines that explain it.

## Start with one note

1. **[Download Keystave](https://github.com/vzt7/keystave/releases)** for macOS, Windows or Linux and open a local folder. You can skip model setup and start offline.
2. **Choose Note** or press **Cmd/Ctrl+Shift+J** in the app. Press Enter to save a new Markdown file. Shift+Enter adds a line. You can start the next note as soon as the original is saved.
3. **Use Chat** to ask questions or request edits. To keep a message as a separate file, choose **Save as note**.

## Let the agent maintain links

**Set up once per project.** Connect a model that supports OpenAI-compatible tool calls. Choose **Ask before high-risk operations** or **Fully autonomous** in Settings. Click **Auto-organize off** next to Note, choose a folder, turn on the switch and select **Allow & enable**. Start with `Inbox/`. Leaving the folder blank includes all eligible project notes and still saves quick notes in `Inbox/`.

**What you authorize.** Auto-organize sends the selected model one complete UTF-8 Markdown note at a time, along with related node summaries from across the project. This covers eligible files already in the folder and its subfolders, plus new and edited notes. Even a one-line edit sends that note again so the agent can check earlier claims and update line citations. For a one-time import with a plan you approve first, use the read-only scan in the import guide instead.

**What happens as you write.** On the main branch of the open project, Keystave detects saved changes, including edits made outside the app. Your agent extracts key points, updates links and cites the source lines in a separate case. Check the status beside Note or open **History** to inspect and undo changes.

**Optional help with different wording.** An old note might say “payment requests must be idempotent” and a new one “I tapped Pay twice and saw only one charge.” To help the agent find the earlier point, enable **Semantic Recall** in Settings → Plugins, configure an embedding model and confirm **Index sources notes** for this project. Leave **Auto Incremental Index** on to keep up with edits.

This permission sends chunks of eligible notes across the **whole project** to the embedding endpoint, including notes outside the Auto-organize folder. Auto-organize uses the current note to look for similar points already in the graph. The agent decides which links the evidence supports. With the plugin off, consent missing or the service unavailable, ordinary text matching, existing links and recent points still work.

## What changed since we made that decision?

Save these two notes separately with Auto-organize enabled.

> Three members work until 7 pm. We chose Friday at 7:30 pm for book club.

> Book club needs to finish by 8:40 pm because the last bus leaves at 9 pm.

Now change the second file in any editor to “We need to finish by 7:10 pm because the last bus leaves at 7:30 pm.” The meeting would end before it starts. The agent can flag that conflict for **Review** while keeping the original decision. Results depend on the model and the context it sees.

- **Review a change.** Open the source to check the wording. For a cited node on the canvas, choose **View canvas** or **Discuss in Chat**. Discussion prepares a draft for you to send. **Mark reviewed** dismisses that finding for this revision and leaves the graph unchanged.
- **Explore on your own.** Select the decision on the canvas. Follow a connection to the reason and open its citation to check the original passage.
- **Ask for a guided view.** Select the meeting time and check that **Follow agent** is on. Ask the built-in agent, “Show me why we chose 7:30. Focus on the reason, then open the cited note.” Move the canvas yourself or click **Pause following** to take over. In **References only** mode, you choose which links to open. **Return to start** restores the selection, time and branch from before the first jump.

To ask about two notes together, select one node and Shift-click the other. For a larger group, click **Box select** beside the zoom level and drag around the nodes. Hold Shift to add more. Choose **Discuss in Chat** to add the selection to your draft. Check the references above your message before sending. **Clear** removes the canvas selection and keeps the references you pinned.

The timeline shows which nodes were visible on a given day and their status. Text and links reflect the current files. To try a Saturday meeting without changing the original plan, create a **What-If** branch.

## Your files stay yours

Keystave leaves your files in place. The local `.keystave/` folder holds structured Markdown, alternative scenarios, and a search index you can rebuild. You can still use your editor, Git, and backups.

Auto-organize writes to `.keystave/cases/organized-notes.md` and leaves the source files intact. Missing sources, manually edited nodes and uncertain matches may need review. Old claims can remain visible until you resolve them.

- **Offline or away.** You can pause organizing and keep writing. Temporary connection failures retry automatically. Keystave checks for changes when you reopen the project. A different provider, endpoint or model needs renewed approval.
- **Long notes.** Auto-organize has no file-size cutoff. The model needs room for the note, instructions, related context and reply. If the provider rejects the request or reaches its output limit, open **Auto-organize** to see the reason. Your note and existing links stay intact. Adjust the model or service settings and choose **Retry**, or edit the note to queue a new revision.

In Chat, the selected model can receive your message, project context and tool results. When the agent reads a document, the result includes its full text. A single turn can include several documents. You can use a local model. External clients handle information according to their own settings.

<details>
<summary>AI connections</summary>

- **Built-in agent.** Connect a model that supports tool calls through Ollama, LM Studio, or an OpenAI-compatible API. The agent can navigate the workbench and, with write permission, edit free-form notes and update structured nodes.
- **External agents.** Use Cursor, Codex CLI, OpenCode, DSH, or Pi through MCP to read notes and update structured nodes and links. By default, writes require a client that supports confirmation. The Keystave MCP server does not expose free-form editing or canvas navigation. An external agent can edit Markdown through its own authorized file access.

**Share a selection with an external agent.** In Canvas or Board, select the meeting time and the last bus. Choose **Copy for MCP**, review the project ID, node IDs, file paths, date and branches, then copy and paste into the external chat. Ask “Use these recall arguments to check the plan as of this date. Which notes support it?” Your selection and draft stay private until you share them. The MCP project scope in Settings controls which project files the client can read, including files outside your selection.

**Follow MCP** shows new external writes in your current canvas view. When an edit comes in, move the canvas to take over or use the separate MCP switch in the top bar. Keystave remembers your choice. Pausing lets you review edits from **History** without changing write permissions. **Return to start** restores your previous view and pauses following.

</details>

<details>
<summary>CLI and headless MCP</summary>

Download the `keystave-cli` archive from [Releases](https://github.com/vzt7/keystave/releases):

```bash
keystave init ./my-vault
keystave status --vault ./my-vault
keystave rebuild --vault ./my-vault
keystave undo --vault ./my-vault
keystave mcp --vault ./my-vault
```

</details>

<details>
<summary>Build from source</summary>

Requires **Rust** (stable), **Node.js 24+**, and **pnpm**:

```bash
pnpm install
pnpm dev
pnpm tauri:build
cargo build --release -p ks
```

</details>

## License

Keystave first-party code, documentation, tests, configuration, and release files are licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). The license uses the custom SPDX identifier `LicenseRef-MITNC-1.0` and includes its excluded-party, notice, flow-down, and trademark-independent terms. Third-party dependencies remain under their respective licenses listed in [`NOTICE`](NOTICE).

The **Keystave** name, logo, and brand assets are trademarks of the author and are not granted for reuse by the code license.
