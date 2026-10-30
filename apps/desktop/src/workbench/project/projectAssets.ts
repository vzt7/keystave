// Per-project asset registry and file content cache.


export interface ProjectAssetDescriptor {
  relPath: string;
  originalName: string;
  category: "asset_image" | "asset_document" | "asset_data" | "asset_binary";
  mimeType: string;
  byteSize: number;
  dataRef?: string;
}

const projectAssetRegistryByProject = new Map<string, ProjectAssetDescriptor[]>();
const projectFileContentCacheByProject = new Map<string, Map<string, string>>();

export function getProjectAssets(projectId: string): ProjectAssetDescriptor[] {
  return projectAssetRegistryByProject.get(projectId) ?? [];
}

export function registerProjectAssets(projectId: string, assets: ProjectAssetDescriptor[]): void {
  const existing = projectAssetRegistryByProject.get(projectId) ?? [];
  const byPath = new Map<string, ProjectAssetDescriptor>();
  for (const item of existing) {
    byPath.set(item.relPath, item);
  }
  for (const item of assets) {
    byPath.set(item.relPath, item);
  }
  projectAssetRegistryByProject.set(projectId, Array.from(byPath.values()));
}

export function cacheProjectFileContent(projectId: string, relPath: string, content: string): void {
  let map = projectFileContentCacheByProject.get(projectId);
  if (!map) {
    map = new Map<string, string>();
    projectFileContentCacheByProject.set(projectId, map);
  }
  map.set(relPath, content);
}

export function getCachedProjectFileContent(projectId: string, relPath: string): string | undefined {
  return projectFileContentCacheByProject.get(projectId)?.get(relPath);
}

export interface ProjectExportSnapshotInput {
  active_project_id?: string;
  active_file_path?: string;
  active_file_content?: string;
  active_mode?: string;
  projects?: Array<{
    project_id: string;
    name: string;
    mode: string;
  }>;
  vault_files?: Array<{
    rel_path: string;
    kind: string;
    title?: string;
    node_count?: number;
  }>;
}
