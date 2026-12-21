<p align="center">
  <img src="assets/brand/keystave-banner.svg" alt="Keystave" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/github/v/release/vzt7/keystave?style=flat-square&label=Release&color=27272a" alt="Release" /></a>
  <a href="https://github.com/vzt7/keystave/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/vzt7/keystave/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/vzt7/keystave/releases"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-27272a?style=flat-square" alt="Platform: macOS | Windows | Linux" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-27272a?style=flat-square" alt="License: MITNC-1.0" /></a>
</p>

# Keystave

**An agent-first notes app that keeps your files local and connects evidence to decisions.**

Keystave turns a folder of notes into a searchable map you can revisit over time. Follow the reasoning behind a decision, test an alternative in a `what-if` branch, and keep your original files as plain Markdown.

## Start here

1. **[Download Keystave](https://github.com/vzt7/keystave/releases)** for macOS, Windows, or Linux.
2. **Open a folder** containing your notes, a Git repository, or an empty directory. Keystave leaves your files in place and adds a local `.keystave/` folder for its index and structured views.
3. **Choose a first action.** Existing notes can be scanned read-only with **Scan All Notes & Propose Plan**. Empty folders can start with **Start 3-Question Kickoff**.

After that, use the canvas or Markdown editor to trace evidence, review a timeline, compare alternatives, and undo writes from Mutation History.

## What you get

- **Connected decisions**. See the evidence, options, dependencies, and outcomes behind a decision.
- **Timeline and what-if branches**. Inspect earlier states or explore another path without changing the main notes.
- **Optional AI assistance**. Use built-in chat or connect an external client through MCP.

## Your files stay yours

Plain Markdown is the source of truth. Keep using your editor, Git, backups, and existing folder structure. Keystave's local `.keystave/` folder stores the derived graph, structured cases, reusable principles, and an index that can be rebuilt from Markdown.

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

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and test instructions.

</details>

## License

Keystave first-party code, documentation, tests, configuration, and release files are licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). The license uses the custom SPDX identifier `LicenseRef-MITNC-1.0` and includes its excluded-party, notice, flow-down, and trademark-independent terms. Third-party dependencies remain under their respective licenses listed in [`NOTICE`](NOTICE).

The **Keystave** name, logo, and brand assets are trademarks of the author and are not granted for reuse by the code license.
