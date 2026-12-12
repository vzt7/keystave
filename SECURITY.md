# Security Policy

## Supported Versions

Security updates are provided for the latest published release on the `main` branch.

| Version | Supported |
| :--- | :--- |
| Latest (`0.1.x`) | Yes |
| Older releases | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via either channel:

1. **GitHub Private Vulnerability Reporting** (preferred): open the repository's **Security** tab and choose **Report a vulnerability**.
2. **Email**: send a report to [vzt7.zed@gmail.com](mailto:vzt7.zed@gmail.com) with the subject `[Security] Keystave: <short summary>`.

Please include:

- A clear description of the vulnerability and potential impact
- Affected component (desktop app, CLI, MCP HTTP endpoint, core library) and version/commit
- Operating system and reproduction steps (or proof of concept)

We aim to acknowledge reports within **72 hours** and coordinate a fix and disclosure timeline with you once confirmed.

## Security Model & Scope

Keystave is designed as a local-first desktop and CLI application with strict trust boundaries:

- **Secret isolation**: BYOK API keys and the MCP HTTP bearer token live only in `~/.keystave/secrets.enc` (an AES-256-GCM encrypted envelope backed by an OS-managed master key via macOS Keychain, Windows DPAPI, or Linux Secret Service, with an explicit owner-only `0600` `~/.keystave/secrets.toml` fallback when no OS keyring is available) or are referenced via `api_key_env` without writing secrets to disk. Secrets are never written into project folders, snapshots, or webview storage.
- **Loopback-only MCP HTTP (`POST /api/mcp`)**: binds exclusively to `127.0.0.1`, enforces a loopback `Host` header allowlist (DNS rebinding protection), rejects requests carrying an `Origin` header, and validates bearer tokens in constant time.
- **WebView & Markdown hardening**: the Tauri v2 desktop window runs with a strict CSP and an explicit command capability allowlist; untrusted LLM Markdown output is sanitized before rendering.
- **Permission gate**: built-in assistant and MCP write tools pass through configurable permission policies (`read_only`, `confirm_writes`, `full_auto`).

### Out of Scope

- Attacks requiring an already-compromised local OS user account with arbitrary filesystem read/write access to `~/.keystave/`.
- Issues in third-party LLM providers or external MCP client applications outside this repository.
