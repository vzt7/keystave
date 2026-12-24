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

1. **[Download Keystave](https://github.com/vzt7/keystave/releases)** for macOS, Windows or Linux. Pick **Model included** to get local matching in the installer or **On demand** for a smaller download. Open a local folder and start writing offline.
2. **Choose Note** or press **Cmd/Ctrl+Shift+J** in the app. Press Enter to save a new Markdown file. Shift+Enter adds a line. You can start the next note as soon as the original is saved.
3. **Use Chat** to ask questions or request edits. To keep a message as a separate file, choose **Save as note**.

## Let the agent maintain links

**Where to save.** Click the folder below the Note input to pick a project folder, enter a new path or rename the current folder in place. Keystave creates `Inbox/` or your new path on first save. Switching folders leaves existing notes in place. Renaming an existing folder moves its contents and updates Keystave citations after confirmation.

**Set up once per project.** Connect a model that supports OpenAI-compatible tool calls. Choose **Ask before high-risk operations** or **Fully autonomous** in Settings. Click **Auto-organize off** in the top right. **Choose folders** starts with your quick note folder selected. Search by name or path, include folders and exclude any subfolders you want to leave out. **Entire project** also covers notes at the project root. Click **Next**, review the scope and model, then confirm. Changing where you save notes leaves this permission unchanged.

**What you authorize.** The agent receives one complete UTF-8 Markdown note at a time and related point summaries from across your project. This covers existing files in the selected folders, new notes and edits made in any editor. Even a one-line edit sends that note again to check claims and update line citations. Comparing newly discovered pairs of points takes additional model calls and may incur charges. For a one-time import with a plan you approve first, use the read-only scan in the import guide.

**How it finds connections by default.** While the project is open on the main branch, the agent extracts points and cites the original lines. Keystave compares keywords, aliases and existing references, then uses a small built-in multilingual model to find points with similar meanings in the selected notes. This matching runs on your device with all plugins off. The agent reviews possible connections in batches before linking them. It can connect “payment requests must be idempotent” with “I tapped Pay twice and saw only one charge.” Extraction and review still use your configured model.

**What you can check.** Click the status in the top right to see progress, recent connections and items to review. Browse all connections by topic, open either source, select both points on the canvas or start a Chat draft with both points attached. Choose **Organization settings** to change the scope or pause. Open **History** to inspect and undo changes. Keystave remembers reviewed pairs, including rejected ones, across restarts. When a point changes, it can be checked again. The search is selective and the agent can miss a connection or make a mistake.

**Choose how to find connections.** Both desktop editions use the same model for **Built-in semantic matching**. **Model included** works without a separate model download. **On demand** downloads about 129 MiB from [Hugging Face](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/tree/2c4055b12046f11709e9df2c122e59ffbdc2f900) on first use and shares a 72 MiB cache across projects. The download sends no notes or provider credentials. In-app updates keep your edition.

**Using your own embedding model?** Choose **Semantic Recall plugin** in **Organization settings**. New setups suggest it if the plugin is already enabled. Existing projects keep their saved choice. Both the plugin and **Keywords only** skip the on-demand download.

**While the model downloads.** Keystave can extract points and check keyword matches as long as your configured agent model is reachable. Failed downloads retry automatically. When the model and index are ready, Keystave checks newly discovered candidates and reuses decisions about unchanged points. Organizing a large library can still take many model calls.

**Optional source indexing.** The plugin can use its graph index alone. Enabling **Index sources notes** separately allows the embedding endpoint to receive chunks of eligible notes across the **whole project**, including folders outside Auto-organize. Leave **Auto Incremental Index** on to keep the plugin index current.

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

- **Offline or away.** You can pause organizing and keep writing. Temporary connection failures retry automatically. Keystave checks for changes when you reopen the project. A different provider, endpoint or model needs renewed approval. Projects previously authorized for extraction alone also need approval for the extra link checks.
- **Long notes.** Auto-organize has no file-size cutoff. The model needs room for the note, instructions, related context and reply. If the provider rejects the request or reaches its output limit, open **Auto-organize** to see the reason. Your note and existing links stay intact. Adjust the model or service settings and choose **Retry failed items**, or edit the note to queue a new revision.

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
