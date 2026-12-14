// ============================================================================
// Keystave Desktop Plugin Kernel Public Facade (`pluginSystem.ts`)
// ============================================================================
//
// In-process kernel for bundled plugins (`apps/desktop/src/plugins/*`, see
// `docs/modules/plugin-kernel.md`):
//   1. `pluginContracts.ts`       — SDK types, 19 slot contracts, bridges, core tab table & sanitizers
//   2. `vaultGraphIndex.ts`       — Branch-scoped indexed graph topology & degree queries
//   3. `pluginSlotRegistry.ts`    — Generic slot registry (one map per slot kind), services & event bus
//   4. `pluginPersistenceStore.ts`— Enabled flags, scoped storage & declarative settings
//   5. `pluginDomMounter.ts`      — Dirty-checked DOM slot reconciler & custom modal manager
//   6. `pluginHostKernel.ts`      — `KeystavePluginHost` lifecycle state machine & circuit breaker
//   7. `riskRadarPlugin.ts`       — Official Risk Radar plugin
//   8. `boardViewPlugin.ts`       — Official Read-Only Document Board view plugin
//   9. `semanticRecallPlugin.ts`  — Official Semantic Recall plugin (`ext.semantic-recall`, Route 3)

export * from "./plugins/pluginContracts.ts";
export * from "./plugins/vaultGraphIndex.ts";
export * from "./plugins/pluginSlotRegistry.ts";
export * from "./plugins/pluginPersistenceStore.ts";
export * from "./plugins/pluginDomMounter.ts";
export * from "./plugins/pluginHostKernel.ts";
export * from "./plugins/riskRadarPlugin.ts";
export * from "./plugins/boardViewPlugin.ts";
export * from "./plugins/semanticRecallPlugin.ts";
