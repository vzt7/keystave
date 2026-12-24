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

**Jot down a thought. Let your agent organize and link your notes. Explore on your own or together.**

In **Note**, press Enter to save your words directly to a local Markdown file, even offline. Use Shift+Enter for a new line. Open Note from anywhere in the app with Cmd/Ctrl+Shift+J. In **Chat**, ask questions, request edits or choose **Save as note** on a message you want to keep.

**Auto-organize is optional.** Connect a built-in model that supports OpenAI-compatible tool calls and select **Confirm Risky** or **Autonomous**. Open **Auto-organize** next to Note, choose a folder and approve access. The model can receive existing and future Markdown notes under that folder and related node summaries from across the project. Start with the default `Inbox/` to limit which notes it reads. A blank folder includes all eligible notes in the project.

## Try it with a book club plan

Save these two thoughts separately in **Note**.

> Three members work until 7 pm. We chose Friday at 7:30 pm for book club.

> Book club needs to finish by 8:40 pm because the last bus leaves at 9 pm.

With Auto-organize enabled, watch the status next to Note, then open the canvas. Try changing the second file in any editor to “We need to finish by 7:10 pm because the last bus leaves at 7:30 pm.” Check whether the agent connects this change to the original decision and flags the conflict. Review its reasoning against the cited lines. Results depend on your model and the related notes it sees.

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

While the project is open on `main`, Auto-organize picks up saved changes from Keystave, another editor or an external agent with file access. It checks again when you reopen the project. Its updates go to a separate case with line citations. Check **History** to inspect or undo writes. Missing sources, manually changed nodes and uncertain matches may need review. Old claims can remain visible until you resolve them.

The organizer handles eligible UTF-8 Markdown sources up to 64 KiB each. It skips ignored files. You can pause it and keep taking notes. Changes to the selected endpoint or model require renewed approval.

When you use the built-in agent, the selected model can receive your message, project context, and the results of tool calls. You can use a local model. External clients handle information according to their own settings.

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
