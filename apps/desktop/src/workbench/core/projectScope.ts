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

export type ProjectScope = ReturnType<typeof projectScope>;

export function matchesScope(scope: ProjectScope, snapshot: ScopeSnapshot | null): boolean {
  const current = projectScope(snapshot);
  return scope.project_id === current.project_id &&
    scope.project_root === current.project_root && scope.branch_id === current.branch_id;
}
