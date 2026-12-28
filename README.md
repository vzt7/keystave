<p align="center">
  <img src="assets/brand/keystave-banner.svg" alt="Keystave — Capture ideas. Organize and explore with your agent." width="100%" />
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

**You take notes. Your agent keeps the connections up to date.**

Keystave keeps your original words in local Markdown. Write in Keystave, use your favorite editor, or let an agent manage the files. With **Auto-extract** on, the built-in agent groups points by topic, links new information to earlier notes and can flag decisions worth revisiting.

Explore the canvas yourself or ask the agent to walk you through a decision. Follow a link back to the exact lines that explain it.

## What changed since we made that decision?

Save these two notes separately with **Auto-extract** enabled:

> Three members work until 7 pm. We chose Friday at 7:30 pm for book club.

> Book club needs to finish by 8:40 pm because the last bus leaves at 9 pm.

Now edit the second file in any editor to “We need to finish by 7:10 pm because the last bus leaves at 7:30 pm.” The meeting would end before it starts. The agent can flag that conflict for **Review** while keeping the original decision, so you can inspect the cited lines on the canvas, discuss it in Chat, or try a Saturday plan on a **What-If** branch. Results depend on the model and the context it sees.

## Start with one note

1. **[Download Keystave](https://github.com/vzt7/keystave/releases/latest)** for macOS, Windows or Linux. Open a folder and start writing offline. The On-demand installer supports keyword search immediately. For local semantic search, download E5 during setup or import the [E5 ZIP](https://github.com/vzt7/keystave/releases/download/e5-small-w4a8-win-v1/keystave-e5-small-w4a8-win-v1.zip) offline.
2. **Choose Note** or press **Cmd/Ctrl+Shift+J** to capture a Markdown file (`Inbox/` by default). Press Enter to save, Shift+Enter for a new line.
3. **Connect a model** (Ollama, LM Studio, or an OpenAI-compatible API with tool calls) to choose **Manual extraction** for selected notes or **Auto-extract** for ongoing updates. Both group points into case files by topic.

See the **[User Guide](docs/user-guide.md)** for full setup, matching options, canvas controls and privacy details.

## Highlights

- **Your files stay yours.** Source notes remain plain Markdown in your project folder, ready for your editor, Git and backups. Structured links, alternative scenarios and a rebuildable search index live in `.keystave/` ([files & offline work](docs/user-guide.md#files-offline-work-and-long-notes)).
- **Auto-extract with on-device matching.** Extracts points with line citations, matches related notes locally across languages, and reviews candidate links with your configured model — or lets you use your own embedding model or keywords only ([setup & matching](docs/user-guide.md#auto-extract-setup-and-scope), [E5 setup](docs/user-guide.md#semantic-search-and-the-e5-model)).
- **Semantic search in Chat and MCP.** Enable Semantic Recall to find related points across languages with the same on-device E5 model. Original notes require a separate project permission. Auto-extract works independently of the plugin.
- **Canvas, timeline and What-If.** Follow cited connections yourself, let the agent guide the view, inspect what stood on a given day on the timeline, or test alternatives on a **What-If** branch ([canvas & review](docs/user-guide.md#reviewing-changes-and-exploring-the-canvas)).
- **Built-in agent and external MCP.** Connect Ollama, LM Studio, or an OpenAI-compatible API, or use Cursor, Codex CLI, OpenCode, DSH or Pi over MCP (writes require confirmation by default). Share canvas selections with **Copy for MCP** and watch external edits live with **Follow MCP** ([external agents & MCP](docs/user-guide.md#external-agents-and-mcp)).
- **Explicit data boundaries.** You choose what the agent and embedding service can access. Every change can be inspected and undone in **History** ([data sent to AI models](docs/user-guide.md#data-sent-to-ai-models)).

<details>
<summary>CLI and headless MCP</summary>

Download the `keystave-cli` archive from [Releases](https://github.com/vzt7/keystave/releases/latest):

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
