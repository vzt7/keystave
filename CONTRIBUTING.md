# Contributing to Keystave

Thank you for your interest in contributing to Keystave.

## Licensing & Contributor Agreement

Keystave is dual-licensed under **AGPL-3.0-only** and a **Commercial License** (see [`README.md`](README.md#license) and [`LICENSE`](LICENSE)).

> By submitting a pull request, patch, or other contribution to this repository, you certify that you have the legal right to submit it and grant the copyright holder (`vzt7`) a perpetual, worldwide, non-exclusive, irrevocable, royalty-free copyright and patent license to use, reproduce, modify, display, perform, sublicense, and distribute your contribution under both **AGPL-3.0-only** and **commercial/proprietary** license terms. You retain copyright to your own contribution.

If you do not agree to these terms, please do not submit pull requests. For substantial architectural changes or new features, opening an issue first is encouraged.

## Development & Pull Requests

- **Setup & build**: Follow **Build from source** in [`README.md`](README.md); see [`package.json`](package.json) for the pinned `pnpm` version and [`.github/workflows/ci.yml`](.github/workflows/ci.yml) for Linux WebKitGTK system dependencies.
- **Architecture & conventions**: Read [`AGENTS.md`](AGENTS.md) for invariants, the `docs/` router, Conventional Commits, and doc-sync rules, and [`DESIGN.md`](DESIGN.md) for UI rules.
- **Verification**: Run the checks in [`AGENTS.md` §4](AGENTS.md#4-verification-gates) (matching [`.github/workflows/ci.yml`](.github/workflows/ci.yml)) before opening a PR.
- **Security**: Report vulnerabilities privately per [`SECURITY.md`](SECURITY.md).
