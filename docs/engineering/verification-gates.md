# Verification Gates

## 1. Mandatory Pre-Commit Commands

```bash
# 1. Frontend (run `build` first whenever `apps/desktop/src/*` is modified)
pnpm --filter @keystone/desktop run build
pnpm --filter @keystone/desktop typecheck
pnpm --filter @keystone/desktop test

# 2. Rust Workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

---

## 2. Permanent Regression Suites & SLA Budgets

| Suite | Entry File | Required Invariants & Performance Budgets |
| :--- | :--- | :--- |
| **M1 Storage & Recall** | [`crates/keystone-core/tests/m1_acceptance.rs`](../../crates/keystone-core/tests/m1_acceptance.rs) | Byte-exact `.md` round-trip after `upsert` + `undo`; single-file sync `<5ms`; 1,000-node hybrid recall `<3ms`; deterministic `ks rebuild` hash |
| **MCP E2E** | [`crates/ks/tests/mcp_e2e.rs`](../../crates/ks/tests/mcp_e2e.rs) | `ks mcp` stdio JSON-RPC for `recall`, `upsert`, `invalidate`, `branch_what_if`, `overview` |
| **M2 Bi-Temporal & Modes** | [`crates/keystone-core/tests/m2_acceptance.rs`](../../crates/keystone-core/tests/m2_acceptance.rs) | Non-destructive `falsified` status + recursive downstream `stale` cascade; `as_of_time` snapshot accuracy; 500-node layout `<3ms` |
| **M3 Renderer** | [`crates/keystone-renderer/tests/m3_acceptance.rs`](../../crates/keystone-renderer/tests/m3_acceptance.rs) | 300 nodes + 500 edges frame time `<8.3ms` (120fps) across camera morph, scrubber, and 3 themes |
| **Desktop & HUD** | [`apps/desktop/src-tauri/src/lib.rs`](../../apps/desktop/src-tauri/src/lib.rs)<br>[`apps/desktop/src/workbench.test.ts`](../../apps/desktop/src/workbench.test.ts) | YAML frontmatter split/join, CodeMirror 6 token scan, IPC contract coverage, HUD DOM invariants |
