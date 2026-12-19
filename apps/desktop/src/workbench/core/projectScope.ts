import type { RuntimeSnapshot } from "./types.ts";

/** Capture primitives when an action starts, before a confirmation or editor flush can yield. */
export function projectScope(snapshot: RuntimeSnapshot | null) {
  return {
    project_id: snapshot?.active_project_id ?? "",
    project_root: snapshot?.active_project_root ?? "",
    branch_id: snapshot?.active_branch_id ?? "main",
  };
}

export type ProjectScope = ReturnType<typeof projectScope>;

export function matchesScope(scope: ProjectScope, snapshot: RuntimeSnapshot | null): boolean {
  const current = projectScope(snapshot);
  return scope.project_id === current.project_id &&
    scope.project_root === current.project_root && scope.branch_id === current.branch_id;
}
