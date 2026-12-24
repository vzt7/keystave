<p align="center">
  <img src="assets/brand/keystave-banner.svg" alt="Keystave — You capture. Your agent organizes. Explore together." width="100%" />
</p>

<p align="center">
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/github/v/release/vzt7/keystave?style=flat-square&label=Release&color=27272a" alt="Release" /></a>
  <a href="https://github.com/vzt7/keystave/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vzt7/keystave/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-27272a?style=flat-square" alt="Platform: macOS | Windows | Linux" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-27272a?style=flat-square" alt="License: MITNC-1.0" /></a>
</p>

# Keystave

**Jot down a thought. Your agent keeps your notes organized. Explore on your own or with your agent.**

Keystave is a local knowledge workspace. Start with a few words in chat, a quick note, or a folder of documents. Your agent can write the Markdown for you, update it as things change, and connect new ideas to earlier notes. Open the canvas anytime to see how they fit together.

## Two ways to explore the same canvas

You tell your agent, “Book club starts Friday at 7:30. Three people work until 7.” Later, you add, “The last bus leaves at 9. Update the plan.” Your agent can link both notes to the meeting time.

- **Explore on your own.** Follow the links from the meeting time to the original notes. Use the timeline to see what you knew when you chose 7:30.
- **Let your agent guide you.** Select the meeting time and ask the built-in agent, “Show me why we picked 7:30.” It can focus the relevant nodes and open the original notes. Move the canvas yourself or click **Pause following** to take over. In **References only** mode, you choose which links to open. **Return to start** restores the selection, time and branch from before the first jump.

To ask about two notes together, select one node and Shift-click the other. Choose **Discuss in Chat** to add both to your draft. Check the references above your message before sending. **Clear** removes the canvas selection and keeps the references you pinned.

Want to try a Saturday afternoon instead? Compare the two plans in a **What-If** branch without changing the original. If a premise later proves wrong, mark it as disproven to see which decisions need another look.

## Start here

1. **[Download Keystave](https://github.com/vzt7/keystave/releases)** for macOS, Windows, or Linux.
2. **Choose how to work.** Set up the built-in agent for guided exploration in **Chat** and **Canvas**, connect an external agent through MCP, or use both. The canvas can follow your external agent’s edits. You can also skip setup and browse or edit locally.
3. **Open a local folder.** Use an empty folder, existing notes, or a Git repository. Ask your agent to save a thought, or have it scan existing notes and propose a plan. Review the plan before it writes the connections.

## Your files stay yours

Keystave leaves your original files in place. The local `.keystave/` folder holds structured Markdown, alternative scenarios, and a searchable index that can be rebuilt from Markdown. Keep using your editor, Git, and backups. Review and undo recorded changes in **History**.

Keystave works without AI. If you connect a local model, an API, or an external client, project content is sent to that model only when you use the connection. API keys stay in the desktop host rather than your project folder or browser storage.

<details>
<summary>AI connections</summary>

- **Built-in assistant** with Ollama, LM Studio's local OpenAI-compatible server, or another OpenAI-compatible API
- **External clients** such as Cursor, Codex CLI, OpenCode, DSH, or Pi through MCP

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
