# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Report them privately via either channel:

1. **GitHub Private Vulnerability Reporting** (preferred): open the repository's **Security** tab and choose **Report a vulnerability**.
2. **Email**: send a report to [vzt7.zed@gmail.com](mailto:vzt7.zed@gmail.com) with the subject `[Security] Keystave: <short summary>`.

Please include the affected component, version/commit, OS, impact, and reproduction steps (or proof of concept). We will acknowledge your report as soon as possible and coordinate a fix and disclosure timeline.

## Security Model & Scope

Keystave is a local-first desktop and CLI application. Trust boundaries and secret-handling invariants are documented in the authoritative specs:

- **Host, WebView CSP & capabilities**: [`docs/arch/system-and-host.md`](docs/arch/system-and-host.md)
- **Local MCP HTTP authentication & loopback guards**: [`docs/standards/ipc-and-mcp-contracts.md`](docs/standards/ipc-and-mcp-contracts.md)
- **BYOK secret storage, permission gates & Markdown sanitization**: [`docs/modules/assistant.md`](docs/modules/assistant.md)

### Out of Scope

- Attacks requiring an already-compromised local OS user account with arbitrary filesystem access to `~/.keystave/`.
- Issues in third-party LLM providers or external MCP client applications outside this repository.
