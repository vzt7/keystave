// ============================================================================
// Keystave Desktop Plugin-First Microkernel Public Facade (`pluginSystem.ts`)
// ============================================================================
//
// Modular 8-Layer Architecture (`apps/desktop/src/plugins/*`):
//   1. `pluginContracts.ts`      — SDK Types, 15 Slot Contracts, Bridges & Sanitizers
//   2. `vaultGraphIndex.ts`      — O(1) Indexed Graph Topology, Degrees & Epistemic Risk Engine
//   3. `pluginSlotRegistry.ts`   — Generic Capability-Gated Slot Registry, Service Bus & Event Bus
//   4. `pluginPersistenceStore.ts` — Registry State, Scoped Storage & Declarative Settings Store
//   5. `pluginSandboxLoader.ts`  — Third-Party URL Loader, ESM->CJS Transpiler & Timeout Guard
//   6. `pluginDomMounter.ts`     — Lazy Dirty-Checked DOM Slot Reconciler & Custom Modal Manager
//   7. `pluginHostKernel.ts`     — `KeystavePluginHost` Lifecycle State Machine & Circuit Breaker
//   8. `builtinCorePlugins.ts` / `riskRadarPlugin.ts` / `presetUrlPlugins.ts` — Domain Plugins

export * from "./plugins/pluginContracts.ts";
export * from "./plugins/vaultGraphIndex.ts";
export * from "./plugins/pluginSlotRegistry.ts";
export * from "./plugins/pluginPersistenceStore.ts";
export * from "./plugins/pluginSandboxLoader.ts";
export * from "./plugins/pluginDomMounter.ts";
export * from "./plugins/pluginHostKernel.ts";
export * from "./plugins/builtinCorePlugins.ts";
export * from "./plugins/riskRadarPlugin.ts";
export * from "./plugins/presetUrlPlugins.ts";
