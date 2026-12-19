import type { RuntimeSnapshot } from "./types.ts";

type ScopeSnapshot = Partial<Pick<RuntimeSnapshot, "active_project_id" | "active_project_root" | "active_branch_id">>;

/** Capture primitives when an action starts, before a confirmation or editor flush can yield. */
export function projectScope(snapshot: ScopeSnapshot | null) {
  return {
    project_id: snapshot?.active_project_id ?? "",
    project_root: snapshot?.active_project_root ?? "",
    branch_id: snapshot?.active_branch_id ?? "main",
  };
}

export function branchGeneration(snapshot: RuntimeSnapshot | null, branchId: string): string | undefined {
  return snapshot?.overview?.what_if_details?.find(detail => detail.branch_id === branchId)?.generation_id;
}

// The target can be a different branch from the active one, including from main.
export type ProjectScope = ReturnType<typeof projectScope> & { targetGeneration?: string };

export function branchScope(snapshot: RuntimeSnapshot | null, branchId: string): ProjectScope {
  const scope = projectScope(snapshot);
  const generation = branchGeneration(snapshot, branchId);
  // A snapshot still being upgraded must never silently downgrade to an unpinned write.
  return branchId.startsWith("what-if/") ? { ...scope, targetGeneration: generation ?? "" } : scope;
}

export function matchesScope(scope: ProjectScope, snapshot: ScopeSnapshot | null): boolean {
  const current = projectScope(snapshot);
  return scope.project_id === current.project_id &&
    scope.project_root === current.project_root && scope.branch_id === current.branch_id;
}
