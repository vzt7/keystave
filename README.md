<p align="center">
  <img src="assets/brand/keystave-banner.svg" alt="Keystave — You capture ideas. Your agent connects them. Explore together." width="100%" />
</p>

<p align="center">
  <a href="https://github.com/vzt7/keystave/releases/latest"><img src="https://img.shields.io/github/v/release/vzt7/keystave?label=release&amp;labelColor=30363D&amp;color=111111" alt="Release" /></a>
  <a href="https://github.com/vzt7/keystave/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vzt7/keystave/ci.yml?branch=main&amp;label=CI&amp;labelColor=30363D&amp;logo=github&amp;logoColor=white" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-111111?labelColor=30363D" alt="License: MITNC-1.0" /></a>
  <a href="https://github.com/vzt7/keystave/releases/latest"><img src="https://img.shields.io/badge/macOS-000000?logo=apple&amp;logoColor=white" alt="macOS" /></a>
  <a href="https://github.com/vzt7/keystave/releases/latest"><img src="assets/badges/windows.svg" alt="Windows" /></a>
  <a href="https://github.com/vzt7/keystave/releases/latest"><img src="assets/badges/linux.svg" alt="Linux" /></a>
</p>

# Keystave

**See what supports an idea, what challenges it, and what depends on it.**

Keystave is a local-first knowledge workspace for you and your AI agent. Write freely in Markdown, using Keystave or your favorite editor. With **Auto-extract** on, your agent organizes ideas by topic, connects related notes, and cites the original passages.

Explore these connections on a visual canvas. Follow the reasoning behind an idea, ask your agent to explain a relationship, or try a different assumption on a What-If branch.

## What does the last bus have to do with book club?

Turn on **Auto-extract** for a folder, then save each note below as a separate file.

> Three of us work until 7 pm, so we agreed to meet for book club on Friday at 7:30 pm.

> Book club needs to finish by 8:40 pm because the last bus leaves at 9 pm.

Now edit the second file in any editor to “Book club needs to finish by 7:10 pm because the last bus leaves at 7:30 pm.” The meeting would have to end 20 minutes before it starts. Your agent can flag this conflict for **Review** without changing the original plan. Follow the connection on the canvas, check the original passages, discuss it in Chat, or try a Saturday meeting on a **What-If** branch. Results depend on the model and the context it sees.

## Start with one note

1. **[Download Keystave](https://github.com/vzt7/keystave/releases/latest)** for macOS, Windows or Linux. Open a folder and start writing offline. Keyword search works right away, and you can turn on local semantic search in one click during setup.
2. **Choose Note** or press **Cmd/Ctrl+Shift+J** to jot down a note (`Inbox/` by default). Press Enter to save or Shift+Enter for a new line.
3. **Connect a model** with tool support through Ollama, LM Studio or an OpenAI-compatible API. Use **Manual extraction** for selected notes or **Auto-extract** for folders you choose. Both group points by topic and cite the original lines.

See the **[User Guide](docs/user-guide.md)** for setup, search options, canvas controls and privacy settings.

## Highlights

- **Keep your notes yours.** Your notes stay in your Markdown folder, ready for your editor, Git and backups. Keystave stores links, alternative scenarios and a rebuildable search index in `.keystave/` ([files & offline work](docs/user-guide.md#files-offline-work-and-long-notes)).
- **Let your agent connect ideas.** Auto-extract finds candidate connections using keywords, the on-device multilingual E5 model or your own embedding service, then has your agent review the matches before linking notes ([setup & matching](docs/user-guide.md#auto-extract-setup-and-scope), [E5 setup](docs/user-guide.md#semantic-search-and-the-e5-model)).
- **Search across languages in Chat and MCP.** Enable the Semantic Recall plugin with E5 so an English query can find a point written in Chinese. Indexing original notes requires separate permission per project, and Auto-extract works even with the plugin off.
- **Explore how ideas evolve.** Trace an idea back to its evidence on the canvas or let the built-in agent guide the view. Use the timeline to see what stood on a given day, or try a different plan on a **What-If** branch without changing the original ([canvas & review](docs/user-guide.md#reviewing-changes-and-exploring-the-canvas)).
- **Bring your own agent.** Use the built-in agent or connect Cursor, Codex CLI, OpenCode, DSH or Pi over MCP. Share a selection with **Copy for MCP** and watch edits on the canvas with **Follow MCP**. MCP writes require confirmation by default ([external agents & MCP](docs/user-guide.md#external-agents-and-mcp)).
- **Stay in control of your data.** Extraction sends each selected note in full, along with related context, to the local or remote model you choose. You can inspect and undo recorded edits in **History** ([data sent to AI models](docs/user-guide.md#data-sent-to-ai-models)).

<details>
<summary>CLI and headless MCP</summary>

Download the `keystave-cli` archive for your platform from [Releases](https://github.com/vzt7/keystave/releases/latest).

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

Install stable **Rust**, **Node.js 24+** and **pnpm**.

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
