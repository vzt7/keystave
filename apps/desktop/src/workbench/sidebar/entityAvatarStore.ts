// Leaf vanilla store persisting per-project built-in entity avatar overrides in localStorage.
// Pure `.ts` so both `.ts` modules and React Islands can read/subscribe without cycles.
import { createStore } from "zustand/vanilla";
import {
  type EntityAvatarSelection,
  isDefaultEntityAvatarSelection,
  normalizeEntityAvatarSelection,
  normalizeEntitySeed,
} from "../../entityAvatar.ts";
import { wakeCanvasFrameLoop } from "../canvas/idleThrottle.ts";

export const ENTITY_AVATAR_STORAGE_KEY = "keystave_entity_avatars_v1";
const DEFAULT_PROJECT_BUCKET = "__default__";

export type ProjectEntityAvatarMap = Record<string, EntityAvatarSelection>;
export type AllProjectEntityAvatars = Record<string, ProjectEntityAvatarMap>;

export interface EntityAvatarStoreState {
  byProject: AllProjectEntityAvatars;
  version: number;
}

export function resolveEntityAvatarProjectKey(projectId?: string | null): string {
  const clean = String(projectId ?? "").trim();
  return clean || DEFAULT_PROJECT_BUCKET;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

function parsePersistedEntityAvatars(raw: string | null): AllProjectEntityAvatars {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: AllProjectEntityAvatars = {};
    for (const [projectKey, rawEntries] of Object.entries(parsed as Record<string, unknown>)) {
      const cleanProj = projectKey.trim();
      if (!cleanProj || !rawEntries || typeof rawEntries !== "object" || Array.isArray(rawEntries)) {
        continue;
      }
      const bucket: ProjectEntityAvatarMap = {};
      for (const [entityKey, rawSel] of Object.entries(rawEntries as Record<string, unknown>)) {
        const cleanEntity = normalizeEntitySeed(entityKey);
        const normalized = normalizeEntityAvatarSelection(rawSel);
        if (normalized && !isDefaultEntityAvatarSelection(normalized)) {
          bucket[cleanEntity] = normalized;
        }
      }
      if (Object.keys(bucket).length > 0) {
        out[cleanProj] = bucket;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export const entityAvatarStore = createStore<EntityAvatarStoreState>(() => ({
  byProject: parsePersistedEntityAvatars(getDefaultStorage()?.getItem(ENTITY_AVATAR_STORAGE_KEY) ?? null),
  version: 0,
}));

export function getEntityAvatarStoreVersion(): number {
  return entityAvatarStore.getState().version;
}

export function loadEntityAvatarsFromStorage(
  storage?: Pick<Storage, "getItem"> | null,
): AllProjectEntityAvatars {
  const target = storage === undefined ? getDefaultStorage() : storage;
  const parsed = parsePersistedEntityAvatars(target?.getItem(ENTITY_AVATAR_STORAGE_KEY) ?? null);
  entityAvatarStore.setState((prev) => ({ byProject: parsed, version: prev.version + 1 }));
  return parsed;
}

function persistEntityAvatars(
  byProject: AllProjectEntityAvatars,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    if (Object.keys(byProject).length === 0) {
      target.removeItem(ENTITY_AVATAR_STORAGE_KEY);
    } else {
      target.setItem(ENTITY_AVATAR_STORAGE_KEY, JSON.stringify(byProject));
    }
  } catch {
    // Ignore quota or storage write errors
  }
}

export function getEntityAvatarSelection(
  projectId: string | null | undefined,
  entityName: string,
): EntityAvatarSelection | null {
  const projKey = resolveEntityAvatarProjectKey(projectId);
  const cleanEntity = normalizeEntitySeed(entityName);
  return entityAvatarStore.getState().byProject[projKey]?.[cleanEntity] ?? null;
}

export function setEntityAvatarSelection(
  projectId: string | null | undefined,
  entityName: string,
  selection: EntityAvatarSelection | null,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): EntityAvatarSelection | null {
  const projKey = resolveEntityAvatarProjectKey(projectId);
  const cleanEntity = normalizeEntitySeed(entityName);
  const normalized = normalizeEntityAvatarSelection(selection);
  const effective = normalized && !isDefaultEntityAvatarSelection(normalized) ? normalized : null;

  const prevAll = entityAvatarStore.getState().byProject;
  const prevBucket = prevAll[projKey] ?? {};
  const nextBucket: ProjectEntityAvatarMap = { ...prevBucket };

  if (effective) {
    nextBucket[cleanEntity] = effective;
  } else {
    delete nextBucket[cleanEntity];
  }

  const nextAll: AllProjectEntityAvatars = { ...prevAll };
  if (Object.keys(nextBucket).length > 0) {
    nextAll[projKey] = nextBucket;
  } else {
    delete nextAll[projKey];
  }

  entityAvatarStore.setState((prev) => ({ byProject: nextAll, version: prev.version + 1 }));
  persistEntityAvatars(nextAll, storage);
  wakeCanvasFrameLoop();
  return effective;
}

export function resetEntityAvatarStoreForTest(): void {
  entityAvatarStore.setState((prev) => ({ byProject: {}, version: prev.version + 1 }));
}
