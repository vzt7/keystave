# Contributing to Keystave

Thank you for your interest in contributing to Keystave.

## Licensing & Contributor Agreement

Keystave is dual-licensed under the **GNU Affero General Public License v3.0 only (AGPL-3.0-only)** and a **Commercial License** (see [`README.md`](README.md#license) and [`LICENSE`](LICENSE)).

Because Keystave offers commercial licensing alongside AGPL-3.0-only, any contribution submitted to this repository must be clear for inclusion under both licenses:

> By submitting a pull request, patch, or other contribution to this repository, you certify that you have the legal right to submit the contribution and you grant the copyright holder (`vzt7`) a perpetual, worldwide, non-exclusive, irrevocable, royalty-free copyright and patent license to use, reproduce, modify, display, perform, sublicense, and distribute your contribution under both **AGPL-3.0-only** and **commercial/proprietary** license terms. You retain copyright to your own contribution.

If you do not agree to these terms, please do not submit pull requests. For substantial architectural changes or new features, opening an issue to discuss the design first is encouraged.

## Development Setup

### Prerequisites

- **Rust** (stable toolchain with `rustfmt` and `clippy`)
- **Node.js 24+** and **pnpm** (`corepack enable` or `pnpm@12.18.0`)
- **Python 3** (used by repository verification scripts)

On **Linux (Ubuntu/Debian)**, install the native Tauri / WebKitGTK build dependencies:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  build-essential pkg-config libssl-dev \
  libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev patchelf xdg-utils
```

### Common Commands

```bash
pnpm install                # Install frontend workspace dependencies
pnpm dev                    # Launch desktop workbench in dev mode
pnpm tauri:build            # Build native installer bundles
cargo build --release -p ks # Build standalone `keystave` CLI
```

> **Note:** `apps/desktop/src-tauri` embeds `apps/desktop/dist/` at compile time. After modifying `apps/desktop/src/` or `apps/desktop/index.html`, always run `pnpm --filter @keystave/desktop run build` before `cargo test` or `cargo clippy`.

## Project Conventions

- Read [`AGENTS.md`](AGENTS.md) for architectural invariants, the documentation router (`docs/`), and doc-sync rules.
- Read [`DESIGN.md`](DESIGN.md) when modifying UI tokens, components, or stylesheets.
- Keep documentation updated in the same commit when changing documented behavior.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat(<scope>):`, `fix(<scope>):`, `docs(<scope>):`, `refactor(<scope>):`).

## Verification Before Opening a PR

Run the same gates that CI enforces:

```bash
python3 scripts/check-docs.py
python3 scripts/check-version.py
python3 scripts/build-updater-manifest.py --self-test
python3 scripts/seed-mock-data.py --verify-manifest

pnpm --filter @keystave/desktop run build
pnpm --filter @keystave/desktop typecheck
pnpm --filter @keystave/desktop test

cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build -p keystave-desktop-tauri --example agent_ipc_stdio
pnpm --filter @keystave/desktop run test:agentic
```

## Security Issues

Please report security vulnerabilities privately as described in [`SECURITY.md`](SECURITY.md).
