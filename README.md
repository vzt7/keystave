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

**Jot down a thought. Ask your agent to organize it. Explore on your own or together.**

Keystave keeps your notes in a local folder. You can write a quick note yourself or ask the built-in agent to save your words, update a Markdown note, and connect related ideas on the canvas.

**Ask explicitly for what you want saved.** An agent can reply in Chat without writing a note. To keep your exact words, ask it to save them in a note and cite it. Check **History** to review the changes.

## Try it with a book club plan

In **Chat**, try these two requests, one at a time.

> We chose Friday at 7:30 pm for book club because three members work until 7. Save my words in a note and link the reason to the decision on the canvas. Cite the note.

> The last bus leaves at 9 pm. Add that to the same note and link it to the plan. Keep the start time.

- **Explore on your own.** Select the decision on the canvas. Follow a connection to the reason and open its citation to check the original passage.
- **Ask for a guided view.** Select the meeting time and check that **Follow agent** is on. Ask the built-in agent, “Show me why we chose 7:30. Focus on the reason, then open the cited note.” Move the canvas yourself or click **Pause following** to take over. In **References only** mode, you choose which links to open. **Return to start** restores the selection, time and branch from before the first jump.

To ask about two notes together, select one node and Shift-click the other. For a larger group, click **Box select** beside the zoom level and drag around the nodes. Hold Shift to add more. Choose **Discuss in Chat** to add the selection to your draft. Check the references above your message before sending. **Clear** removes the canvas selection and keeps the references you pinned.

The timeline shows which nodes were visible on a given day and their status. Text and links reflect the current files. To try a Saturday meeting without changing the original plan, create a **What-If** branch.

## Start here

1. **[Download Keystave](https://github.com/vzt7/keystave/releases)** for macOS, Windows, or Linux.
2. **Choose how to work.** Connect the built-in agent, an external MCP client, or both. You can skip setup to browse and edit locally.
3. **Open a local folder.** Start with an empty folder, existing notes, or a Git repository. For a folder of notes, use the built-in import guide to scan them read-only. Review the proposed plan before approving extraction.

## Your files stay yours

Keystave leaves your files in place. The local `.keystave/` folder holds structured Markdown, alternative scenarios, and a search index you can rebuild. You can still use your editor, Git, and backups.

When you use the built-in agent, the selected model can receive your message, project context, and the results of tool calls. You can use a local model. External clients handle information according to their own settings.

<details>
<summary>AI connections</summary>

- **Built-in agent.** Connect a model that supports tool calls through Ollama, LM Studio, or an OpenAI-compatible API. The agent can navigate the workbench and, with write permission, edit free-form notes and update structured nodes.
- **External agents.** Use Cursor, Codex CLI, OpenCode, DSH, or Pi through MCP to read notes and update structured nodes and links. By default, writes require a client that supports confirmation. Only the built-in agent can edit free-form notes and use navigation tools directly.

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
